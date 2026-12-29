import { createHash } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import { availableParallelism, homedir, totalmem } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { ContainerHostCreateResult } from '#shared/container-host/container-host-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { pinnedNodeRuntimeAsset } from '#shared/node-runtime/node-runtime-pin'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '#shared/remote-runtime/host-store/runtime-environment-store'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { parseOrcadReadinessOutput } from '../managed-server/install/orcad-remote-launch'
import { tunneledOrcadPairingCode } from '../managed-server/lifecycle/orcad-tunneled-pairing'
import { materializeCachedNodeRuntime } from '../node-runtime/pinned-runtime-materializer'
import { materializeOrcadArtifact } from '../orcad/artifact-slots/orcad-artifact-materializer'
import type { Store } from '../persistence/loading-store/store'
import type { ServeReadiness } from '../server/serve-readiness'
import {
  deleteContainerHost,
  readContainerHosts,
  saveContainerHost,
  type ContainerHostRecord
} from './container-host-store'
import { ensureContainerImage } from './container-image'
import { readGitAuthor, readProjectFolders } from './container-project-folders'
import { CONTAINER_READY_FILE, containerRunArgs, projectMounts } from './container-run-args'
import {
  containerHostsAvailable,
  ensureContainerService,
  pathExists,
  readContainerState,
  runContainerTool
} from './container-tool'

const TARGET = 'linux-arm64-glibc'
const READY_TIMEOUT_MS = 60_000

const creating = new Map<string, Promise<ContainerHostCreateResult>>()
const starting = new Map<string, Promise<void>>()

/** One operation at a time for each key: the app start and a click on Connect can overlap. */
function once<T>(running: Map<string, Promise<T>>, key: string, run: () => Promise<T>): Promise<T> {
  const current = running.get(key)
  if (current) {
    return current
  }
  const next = run().finally(() => running.delete(key))
  running.set(key, next)
  return next
}

function userData(): string {
  return getAppEnvironment().getPath('userData')
}

/** Starts a container for the git repos that the project has on this Mac, and saves its server. */
export function createContainerHost(
  store: Pick<Store, 'getProjects' | 'getProjectHostSetups' | 'getSettings'>,
  projectId: string
): Promise<ContainerHostCreateResult> {
  return once(creating, projectId, () => create(store, projectId))
}

async function create(
  store: Pick<Store, 'getProjects' | 'getProjectHostSetups' | 'getSettings'>,
  projectId: string
): Promise<ContainerHostCreateResult> {
  if (!(await containerHostsAvailable())) {
    throw new Error("Install Apple's container tool first.")
  }
  const project = store.getProjects().find((entry) => entry.id === projectId)
  const setups = store
    .getProjectHostSetups()
    .filter((setup) => setup.projectId === projectId && setup.hostId === LOCAL_EXECUTION_HOST_ID)
  if (!project || setups.length === 0) {
    throw new Error('This project has no repos on this Mac.')
  }
  if (project.members && project.members.length > 1) {
    throw new Error('A project with more than one repository or folder cannot run in a container.')
  }
  const folder = setups.find(isFolderRepo)
  if (folder) {
    throw new Error(`Only git repos can run in a container. ${folder.path} is a plain folder.`)
  }
  const repos = await Promise.all(
    setups.map(async (setup) => ({ setupId: setup.id, path: await realpath(setup.path) }))
  )
  // A project id can change when the user adds the repo again; the path finds the old volume.
  // Another Orca profile gets its own container.
  const id = createHash('sha256').update(`${userData()}\0${repos[0].path}`).digest('hex')
  const containerName = `orca-${id.slice(0, 12)}`
  if ((await readContainerHosts(userData())).some((host) => host.containerName === containerName)) {
    throw new Error('This project has a container already. Remove that server first.')
  }
  const worktrees = join(store.getSettings().workspaceDir, containerName)
  await mkdir(worktrees, { recursive: true })
  const worktreeFolder = await realpath(worktrees)
  const record: ContainerHostRecord = {
    environmentId: '',
    containerName,
    port: await freePort(),
    projectFolders: projectMounts(
      [...(await readProjectFolders(repos.map((repo) => repo.path))), worktreeFolder],
      homedir()
    ),
    worktreeFolder,
    gitConfig: await readGitAuthor(repos[0].path),
    build: ''
  }
  await ensureContainerService()
  let environmentId: string | null = null
  try {
    const { build, readiness } = await runNewContainer(record)
    const environment = await addEnvironmentFromPairingCode(userData(), {
      name: `${project.displayName} (container)`,
      pairingCode: tunneledOrcadPairingCode(readiness, record.port),
      hostPlatform: 'linux'
    })
    environmentId = environment.id
    await saveContainerHost(userData(), { ...record, environmentId, build })
    return { environmentId, worktreeFolder, repos }
  } catch (error) {
    await deleteContainer(containerName).catch((cause: unknown) =>
      console.warn(`[container-hosts] Could not delete ${containerName}:`, cause)
    )
    if (environmentId) {
      await removeEnvironment(userData(), environmentId)
    }
    throw error
  }
}

/** Starts the container of this server when it does not run. Does nothing for other servers. */
export async function ensureContainerHostRunning(environmentId: string): Promise<void> {
  const record = (await readContainerHosts(userData())).find(
    (host) => host.environmentId === environmentId
  )
  if (record) {
    await once(starting, record.containerName, () => ensureRunning(record))
  }
}

async function ensureRunning(record: ContainerHostRecord): Promise<void> {
  await ensureContainerService()
  const state = await readContainerState(record.containerName)
  if (state === 'running') {
    return
  }
  if (state === 'stopped' && record.build === (await currentBuild()).build) {
    try {
      await runContainerTool(['start', record.containerName])
      await waitUntilReady(record.containerName)
      return
    } catch (error) {
      // For example, a mounted worktree does not exist anymore.
      console.warn(`[container-hosts] Creating ${record.containerName} again:`, error)
    }
  }
  const { build } = await runNewContainer(record)
  await saveContainerHost(userData(), { ...record, build })
}

/** Deletes the container of this server. Its volume stays, with the sign-ins and the chats. */
export async function removeContainerHost(environmentId: string): Promise<void> {
  const record = (await readContainerHosts(userData())).find(
    (host) => host.environmentId === environmentId
  )
  if (!record) {
    return
  }
  await starting.get(record.containerName)?.catch(() => undefined)
  await ensureContainerService()
  await deleteContainer(record.containerName)
  await deleteContainerHost(userData(), environmentId)
}

export async function startContainerHosts(): Promise<void> {
  if (!(await containerHostsAvailable())) {
    return
  }
  for (const { environmentId, containerName } of await readContainerHosts(userData())) {
    void ensureContainerHostRunning(environmentId).catch((error: unknown) =>
      console.warn(`[container-hosts] Could not start ${containerName}:`, error)
    )
  }
}

async function currentBuild() {
  const image = await ensureContainerImage()
  const serverDir = await materializeOrcadArtifact(TARGET)
  const node = await materializeCachedNodeRuntime(TARGET, join(userData(), 'orcad-artifacts'), {})
  return {
    build: `${image} ${basename(serverDir)}`,
    image,
    server: {
      serverDir,
      nodeDir: dirname(node),
      nodeName: basename(node),
      nodeSha256: pinnedNodeRuntimeAsset(TARGET).executableSha256
    }
  }
}

async function runNewContainer(
  record: ContainerHostRecord
): Promise<{ build: string; readiness: ServeReadiness }> {
  const { build, image, server } = await currentBuild()
  const folders = await Promise.all(
    record.projectFolders.map(async (path) => ((await pathExists(path)) ? path : null))
  )
  await deleteContainer(record.containerName)
  await runContainerTool(
    containerRunArgs({
      name: record.containerName,
      image,
      port: record.port,
      cpus: availableParallelism(),
      memoryGb: Math.max(2, Math.floor(totalmem() / 2 ** 30 / 2)),
      homeDir: homedir(),
      projectFolders: folders.filter((path) => path !== null),
      server,
      gitConfig: record.gitConfig
    })
  )
  return { build, readiness: await waitUntilReady(record.containerName) }
}

async function deleteContainer(name: string): Promise<void> {
  if (await readContainerState(name)) {
    await runContainerTool(['delete', '--force', name])
  }
}

async function waitUntilReady(name: string): Promise<ServeReadiness> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    // Fails until the container runs.
    const output = await runContainerTool(['exec', name, 'cat', CONTAINER_READY_FILE]).catch(
      () => ''
    )
    const parsed = parseOrcadReadinessOutput(output)
    if (parsed.state === 'ready') {
      return parsed.readiness
    }
    if (parsed.state === 'malformed') {
      throw new Error(`The Orca server in the container did not start: ${parsed.reason}`)
    }
    await delay(500)
  }
  const log = await runContainerTool(['logs', name]).catch(String)
  throw new Error(`The Orca server in the container did not start: ${log.trim().slice(-1500)}`)
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() =>
        typeof address === 'object' && address
          ? resolve(address.port)
          : reject(new Error('No free port.'))
      )
    })
  })
}
