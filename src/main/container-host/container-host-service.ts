import { mkdir, readdir, rmdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { availableParallelism, homedir, totalmem } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { isContainerRuntime } from '#shared/container-host/container-host-types'
import { listEphemeralVmRuntimesAsync } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { parseOrcadReadinessOutput } from '../managed-server/install/orcad-remote-launch'
import type { ServeReadiness } from '../server/serve-readiness'
import {
  deleteContainerHost,
  readContainerHosts,
  saveContainerHost,
  type ContainerHostRecord
} from './container-host-store'
import { passGithubSignIn } from './container-github-sign-in'
import { ensureContainerImage } from './container-image'
import { CONTAINER_READY_FILE, containerRunArgs, containerVolume } from './container-run-args'
import { readContainerServer } from './container-server'
import {
  ensureContainerService,
  pathExists,
  readContainerHostSupport,
  readContainerState,
  runContainerTool
} from './container-tool'

const READY_TIMEOUT_MS = 60_000

const starting = new Map<string, Promise<boolean>>()
/** Starts and removals of one container, one after the other. */
const lifecycle = new Map<string, Promise<void>>()
/** `off` until this process starts containers: a second Orca that quits at once must not stop them. */
let phase: 'off' | 'on' | 'quitting' = 'off'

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

/** Starts the container of this server when it does not run. True when it had to start. */
export async function ensureContainerHostRunning(environmentId: string): Promise<boolean> {
  const containerName = (await findRecord(environmentId))?.containerName
  if (!containerName) {
    return false
  }
  return once(starting, containerName, async () => {
    const started = await runKeyedSerializedOperation(lifecycle, containerName, async () => {
      // Read again: a removal can finish while this start waits.
      const record = await findRecord(environmentId)
      return record && phase !== 'quitting' ? ensureRunning(record) : null
    })
    if (started === null) {
      return false
    }
    // Not in the operation above: a slow sign-in must not delay the stop at quit.
    await passGithubSignIn(containerName)
    return started
  })
}

async function findRecord(environmentId: string): Promise<ContainerHostRecord | undefined> {
  return (await readContainerHosts(userData())).find((host) => host.environmentId === environmentId)
}

async function ensureRunning(record: ContainerHostRecord): Promise<boolean> {
  await ensureContainerService()
  const state = await readContainerState(record.containerName)
  if (state === 'running') {
    return false
  }
  if (state === 'stopped' && record.build === (await currentBuild()).build) {
    try {
      await runContainerTool(['start', record.containerName])
      await waitUntilReady(record.containerName)
      return true
    } catch (error) {
      // For example, a mounted folder does not exist anymore.
      console.warn(`[container-hosts] Creating ${record.containerName} again:`, error)
    }
  }
  const { build } = await runNewContainer(record)
  await saveContainerHost(userData(), { ...record, build })
  return true
}

/** Deletes the container of this server. A container of a whole project keeps its volume, as before. */
export async function removeContainerHost(environmentId: string): Promise<void> {
  const record = await findRecord(environmentId)
  if (record) {
    await removeContainer(record.containerName, { keepsVolume: !record.checkout })
  }
}

/** Does nothing for the parts that do not exist, so a failed removal can run again. */
export function removeContainer(
  containerName: string,
  { keepsVolume = false } = {}
): Promise<void> {
  return runKeyedSerializedOperation(lifecycle, containerName, () =>
    removeContainerNow(containerName, keepsVolume)
  )
}

async function removeContainerNow(containerName: string, keepsVolume: boolean): Promise<void> {
  await ensureContainerService()
  await deleteContainer(containerName)
  if (!keepsVolume) {
    await deleteContainerVolume(containerVolume(containerName))
  }
  const record = (await readContainerHosts(userData())).find(
    (host) => host.containerName === containerName
  )
  if (record) {
    // Each project has its own folder in it. rmdir fails when a folder still has files; those stay.
    const inner = await readdir(record.worktreeFolder).catch(() => [])
    for (const folder of [
      ...inner.map((name) => join(record.worktreeFolder, name)),
      record.worktreeFolder
    ]) {
      await rmdir(folder).catch(() => undefined)
    }
    await deleteContainerHost(userData(), record.environmentId)
  }
}

export async function startContainerHosts(): Promise<void> {
  phase = 'on'
  if ((await readContainerHostSupport()) !== 'ready') {
    return
  }
  for (const { environmentId, containerName } of await readContainerHosts(userData())) {
    void ensureContainerHostRunning(environmentId).catch((error: unknown) =>
      console.warn(`[container-hosts] Could not start ${containerName}:`, error)
    )
  }
}

/** For the quit of Orca: stops all containers and refuses new starts. Never rejects. */
export async function stopContainerHosts(): Promise<void> {
  if (phase !== 'on') {
    return
  }
  phase = 'quitting'
  if ((await readContainerHostSupport()) !== 'ready') {
    return
  }
  const hosts = await readContainerHosts(userData()).catch(() => [])
  // A new container has a runtime record from the beginning, but a host record only after the pairing.
  const runtimes = await listEphemeralVmRuntimesAsync(userData()).catch(() => [])
  const names = new Set([
    ...hosts.map((host) => host.containerName),
    ...runtimes.filter(isContainerRuntime).map((runtime) => runtime.id)
  ])
  await Promise.all(
    [...names].map((name) =>
      runKeyedSerializedOperation(lifecycle, name, async () => {
        if ((await readContainerState(name)) === 'running') {
          // Not `stop`, which waits for the server in the container.
          await runContainerTool(['kill', name])
        }
      }).catch((error: unknown) => console.warn(`[container-hosts] Could not stop ${name}:`, error))
    )
  )
}

/** The first start of a container. Waits its turn, so that a quit can stop it too. */
export function createContainer(record: ContainerHostRecord): ReturnType<typeof runNewContainer> {
  return runKeyedSerializedOperation(lifecycle, record.containerName, () => runNewContainer(record))
}

function refuseDuringQuit(): void {
  if (phase === 'quitting') {
    throw new Error('Orca quits, so the container does not start.')
  }
}

async function currentBuild() {
  const server = await readContainerServer(userData())
  // Last, so that the image cannot disappear during the download of the server.
  const image = await ensureContainerImage()
  return { build: `${image} ${server.version}`, image, server }
}

async function runNewContainer(
  record: ContainerHostRecord
): Promise<{ build: string; readiness: ServeReadiness }> {
  refuseDuringQuit()
  const { build, image, server } = await currentBuild()
  const folders = await Promise.all(
    record.projectFolders.map(async (path) => ((await pathExists(path)) ? path : null))
  )
  const signInFolder = join(userData(), 'container-sign-ins')
  await mkdir(signInFolder, { recursive: true, mode: 0o700 })
  // Again, because an image build takes minutes.
  refuseDuringQuit()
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
      signInFolder,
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

async function deleteContainerVolume(name: string): Promise<void> {
  const volumes: { id: string }[] = JSON.parse(
    await runContainerTool(['volume', 'list', '--format', 'json'])
  )
  if (volumes.some((volume) => volume.id === name)) {
    await runContainerTool(['volume', 'delete', name])
  }
}

async function waitUntilReady(name: string): Promise<ServeReadiness> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    refuseDuringQuit()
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

export function freePort(): Promise<number> {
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
