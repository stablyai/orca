import { randomBytes } from 'node:crypto'
import { mkdir, realpath, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import {
  CONTAINER_NAME_PREFIX,
  CONTAINER_RECIPE_ID,
  type ContainerHostCreateResult
} from '#shared/container-host/container-host-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isRepoKeyedProjectId } from '#shared/project/host-setup/project-host-setup-projection'
import type { ProjectMember } from '#shared/project/project-config-types'
import {
  updateEphemeralVmRuntimeStatus,
  upsertEphemeralVmRuntime
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { addEnvironmentFromPairingCode } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { getRepoKind } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { hideContainerCheckouts } from './container-checkouts'
import { cleanupOwnedEphemeralVmRuntime } from './owned-runtime-cleanup'
import { trackLiveEphemeralVmProvision } from './runtime-provisioning-persistence'
import { tunneledOrcadPairingCode } from '../managed-server/lifecycle/orcad-tunneled-pairing'
import type { Store } from '../persistence/loading-store/store'
import { callRuntimeEnvironment } from '../runtime/environments/requests/runtime-environment-transport-routing'
import { preparationPathKey } from '../workspaces/creation/preparation/worktree-create-preparation-claim'
import { discardRepoPreparations } from '../workspaces/creation/preparation/worktree-create-preparation-pool'
import { createContainer, freePort } from '../container-host/container-host-service'
import { saveContainerHost } from '../container-host/container-host-store'
import {
  readGitAuthor,
  readMembers,
  resolveProjectFolders
} from '../container-host/container-project-folders'
import { projectMounts } from '../container-host/container-run-args'
import { passGithubSignIn } from '../container-host/container-github-sign-in'
import { ensureContainerService, readContainerHostSupport } from '../container-host/container-tool'

type ServerRepo = { id: string; path: string }

/** Starts a container for one new workspace of a local repo or folder, and saves its server. */
export async function createContainerHost(
  store: Store,
  { repoId, workspaceName }: { repoId: string; workspaceName: string }
): Promise<ContainerHostCreateResult> {
  if ((await readContainerHostSupport()) !== 'ready') {
    throw new Error("Install Apple's container tool first.")
  }
  const repo = store
    .getRepos()
    .find(
      (entry) => entry.id === repoId && getRepoExecutionHostId(entry) === LOCAL_EXECUTION_HOST_ID
    )
  const setup = store
    .getProjectHostSetups()
    .find((entry) => entry.repoId === repoId && entry.hostId === LOCAL_EXECUTION_HOST_ID)
  const project = store.getProjects().find((entry) => entry.id === setup?.projectId)
  if (!repo || !project) {
    throw new Error('This project has no repo on this Mac.')
  }
  const members = readMembers(store, project)
  const sources = [
    { path: repo.path, kind: getRepoKind(repo) },
    ...members.map(({ sourcePath, kind }) => ({ path: sourcePath, kind }))
  ]
  const [path, ...memberPaths] = await resolveProjectFolders(sources)
  const userDataPath = getAppEnvironment().getPath('userData')
  const containerName = CONTAINER_NAME_PREFIX + randomBytes(6).toString('hex')
  const worktrees = join(store.getSettings().workspaceDir, containerName)
  // Checked before Orca creates anything.
  const folders = projectMounts([path, ...memberPaths, worktrees], homedir())
  await mkdir(worktrees, { recursive: true })
  const worktreeFolder = await realpath(worktrees)
  const createdAt = Date.now()
  // Saved first, so that a crash cannot leave a container that Orca does not know.
  upsertEphemeralVmRuntime(userDataPath, {
    id: containerName,
    recipeId: CONTAINER_RECIPE_ID,
    repoId,
    projectId: project.id,
    workspaceName,
    connectionMode: 'orca-server',
    status: 'provisioning',
    cleanupStatus: 'not_started',
    createdAt,
    updatedAt: createdAt
  })
  const endProvision = trackLiveEphemeralVmProvision(containerName)
  try {
    // Git deletes `.git/worktrees` with the last checkout, and a running container notices that late.
    await Promise.all(
      sources.map((source) => discardRepoPreparations(preparationPathKey(source.path)))
    )
    await ensureContainerService()
    const record = {
      containerName,
      port: await freePort(),
      projectFolders: folders.map((folder) => (folder === worktrees ? worktreeFolder : folder)),
      worktreeFolder,
      gitConfig: await readGitAuthor(path)
    }
    const { build, readiness } = await createContainer({ ...record, environmentId: '', build: '' })
    await passGithubSignIn(containerName)
    const environment = await addEnvironmentFromPairingCode(userDataPath, {
      name: `Container ${workspaceName}`,
      pairingCode: tunneledOrcadPairingCode(readiness, record.port),
      hostPlatform: 'linux',
      source: 'ephemeral-vm'
    })
    updateEphemeralVmRuntimeStatus(userDataPath, containerName, {
      status: 'running',
      runtimeEnvironmentId: environment.id,
      // The real pairing code is a secret and is in the server list already.
      recipeResult: { schemaVersion: 1, pairingCode: 'saved-server', projectRoot: path }
    })
    endProvision()
    await saveContainerHost(userDataPath, { ...record, environmentId: environment.id, build })
    const checkout = await addProject(environment.id, repo, path, project.id, {
      worktreeFolder,
      members: members.map(({ repoId: _onlyOnThisMac, ...member }, index) => ({
        ...member,
        sourcePath: memberPaths[index],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      }))
    })
    await saveContainerHost(userDataPath, {
      ...record,
      environmentId: environment.id,
      build,
      checkout: { repoId: checkout.id, path: checkout.path }
    })
    await hideContainerCheckouts()
    return { runtimeId: containerName, environmentId: environment.id, repoId: checkout.id }
  } catch (error) {
    // First, because the cleanup refuses a container that is still in creation.
    endProvision()
    // Does not throw for a failed deletion: it marks the record, and the settings offer a retry.
    await cleanupOwnedEphemeralVmRuntime(store, userDataPath, containerName)
    await rmdir(worktreeFolder).catch(() => undefined)
    throw error
  }
}

/** Adds the repo or folder on the server, under the same project as on this Mac. */
async function addProject(
  environmentId: string,
  local: Repo,
  path: string,
  projectId: string,
  { worktreeFolder, members }: { worktreeFolder: string; members: ProjectMember[] }
): Promise<ServerRepo> {
  const call = (method: string, params: unknown): Promise<unknown> =>
    callServer(environmentId, method, params)
  const { displayName } = local
  // Without a remote, only a folder can join a project of another host. The update makes it a repo again.
  const { repo } = isRepoKeyedProjectId(projectId)
    ? AddedFolderSchema.parse(
        await call('projectHostSetup.setupExistingFolder', {
          projectId,
          hostId: LOCAL_EXECUTION_HOST_ID,
          path,
          kind: 'folder',
          displayName,
          setupMethod: 'imported-existing-folder'
        })
      ).result
    : AddedRepoSchema.parse(await call('repo.add', { path, kind: getRepoKind(local), displayName }))
  await call('repo.update', {
    repo: `id:${repo.id}`,
    updates: {
      kind: getRepoKind(local),
      worktreeBasePath: worktreeFolder,
      // The other worktrees of the repo are not in the container.
      externalWorktreeVisibility: 'hide',
      externalWorktreeVisibilityPromptDismissedAt: Date.now(),
      externalWorktreeDiscoverySuppressedAt: Date.now(),
      badgeColor: local.badgeColor,
      repoIcon: local.repoIcon,
      // Decides the project of a fork; the container cannot ask GitHub without a sign-in.
      upstream: local.upstream,
      worktreeBaseRef: local.worktreeBaseRef,
      hookSettings: local.hookSettings,
      symlinkPaths: local.symlinkPaths
    }
  })
  if (members.length > 0) {
    await call('project.update', { projectId, updates: { members } })
  }
  return repo
}

const AddedRepoSchema = lazyZodSchema(() =>
  z.object({ repo: z.object({ id: z.string(), path: z.string() }) })
)
const AddedFolderSchema = lazyZodSchema(() => z.object({ result: AddedRepoSchema }))

async function callServer(
  environmentId: string,
  method: string,
  params: unknown
): Promise<unknown> {
  const userDataPath = getAppEnvironment().getPath('userData')
  const response = await callRuntimeEnvironment(userDataPath, environmentId, method, params)
  if (!response.ok) {
    throw new Error(`The container refused ${method}: ${response.error.message}`)
  }
  return response.result
}
