import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  ProjectHostSetupCreateArgs,
  ProjectHostSetupCreateResult,
  ProjectHostSetupDeleteArgs,
  ProjectHostSetupDeleteResult,
  ProjectHostSetupExistingFolderArgs,
  ProjectHostSetupResult,
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult
} from '../../../shared/project/project-types'
import { getProjectHostSetupForRepo } from '../../../shared/project/host-setup/project-host-setup-lookup'
import {
  linkImportedFolderToProject,
  rollbackUnclaimedRegistration,
  type RepositoryMetadataOwner
} from '../../workspaces/catalog/imported-folder-project-link'
import { readCurrentGitRemoteIdentity } from '../../workspaces/catalog/repo-git-remote-identity'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import { updateProjectHostSetupWithProvenKind } from '../../workspaces/catalog/folder-repo-git-conversion'
import { runWorktreeChangeInvalidators } from '../../workspaces/catalog/worktree-change-invalidators'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { emitRepoAdded } from './repo-added-telemetry'
import { notifyReposChanged } from './repos-changed-notification'
import {
  ProjectHostSetupCreateIpcArgs,
  ProjectHostSetupDeleteIpcArgs,
  ProjectHostSetupExistingFolderIpcArgs,
  ProjectHostSetupUpdateIpcArgs,
  parseProjectGroupIpcArgs
} from './repo-ipc-arg-schemas'
import { addLocalRepoFromPath } from './local-repo-registration'
import { ProjectHostSetupFindExistingCheckouts } from '#shared/rpc-contract/projects/project-runtime-params'
import { findExistingCheckouts } from '../../workspaces/catalog/existing-checkout-discovery'
import type { ExistingCheckoutSuggestion } from '#shared/project/host-setup/existing-checkout-suggestions'
import { restoreOrphanedChats } from '../../runtime/repositories/orphaned-chat-restore'
import { sshHostWithoutServerMessage } from '../../../shared/project/host-setup/project-host-setup-target'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import {
  assertWslMoveHostSetupIdWritable,
  assertWslMoveHostSetupWritable
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'

function buildProjectHostSetupResult(store: Store, repo: Repo): ProjectHostSetupResult {
  const setup = getProjectHostSetupForRepo(store.getProjectHostSetups(), repo)
  const project = store.getProjects().find((entry) => entry.id === setup.projectId)
  if (!project) {
    throw new Error(`Project setup was created without a project record: ${setup.projectId}`)
  }
  return { project, setup, repo }
}

export function registerProjectHostSetupHandlers(
  mainWindow: BrowserWindow | null,
  store: Store,
  metadata: RepositoryMetadataOwner,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle(
    'projectHostSetups:create',
    (_event, rawArgs: ProjectHostSetupCreateArgs): ProjectHostSetupCreateResult => {
      const args = parseProjectGroupIpcArgs(
        ProjectHostSetupCreateIpcArgs,
        rawArgs,
        'project_host_setup_create_invalid_args'
      )
      assertWslMoveHostSetupWritable(store, args)
      const result = store.createProjectHostSetup(args)
      if (!result) {
        throw new Error(`Project not found: ${args.projectId}`)
      }
      notifyReposChanged(mainWindow)
      return result
    }
  )

  ipc.handle(
    'projectHostSetups:update',
    async (_event, rawArgs: ProjectHostSetupUpdateArgs): Promise<ProjectHostSetupUpdateResult> => {
      const args = parseProjectGroupIpcArgs(
        ProjectHostSetupUpdateIpcArgs,
        rawArgs,
        'project_host_setup_update_invalid_args'
      )
      assertWslMoveHostSetupIdWritable(store, args)
      const result = await updateProjectHostSetupWithProvenKind(
        store,
        (setupArgs) => {
          assertWslMoveHostSetupIdWritable(store, setupArgs)
          return store.updateProjectHostSetup(setupArgs)
        },
        args
      )
      if (!result) {
        throw new Error(`Project host setup not found: ${args.setupId}`)
      }
      if ('worktreeBasePath' in args.updates && result.repo) {
        void prepareLocalWorktreeRootForRepo(store, result.repo)
        invalidateAuthorizedRootsCache()
      }
      notifyReposChanged(mainWindow)
      return result
    }
  )

  ipc.handle(
    'projectHostSetups:delete',
    (_event, rawArgs: ProjectHostSetupDeleteArgs): ProjectHostSetupDeleteResult => {
      const args = parseProjectGroupIpcArgs(
        ProjectHostSetupDeleteIpcArgs,
        rawArgs,
        'project_host_setup_delete_invalid_args'
      )
      assertWslMoveHostSetupIdWritable(store, args)
      const result = store.deleteProjectHostSetup(args, 'window')
      if (!result) {
        throw new Error(`Project host setup not found: ${args.setupId}`)
      }
      notifyReposChanged(mainWindow)
      return result
    }
  )

  ipc.handle(
    'projectHostSetups:findExistingCheckouts',
    async (_event, rawArgs: unknown): Promise<ExistingCheckoutSuggestion[]> => {
      const args = parseProjectGroupIpcArgs(
        ProjectHostSetupFindExistingCheckouts,
        rawArgs,
        'project_host_setup_find_checkouts_invalid_args'
      )
      return findExistingCheckouts({ ...args, workspaceDir: store.getSettings().workspaceDir })
    }
  )

  ipc.handle(
    'projectHostSetups:setupExistingFolder',
    async (
      _event,
      rawArgs: ProjectHostSetupExistingFolderArgs
    ): Promise<ProjectHostSetupResult> => {
      const args = parseProjectGroupIpcArgs(
        ProjectHostSetupExistingFolderIpcArgs,
        rawArgs,
        'project_host_setup_invalid_args'
      )
      const parsedHost = parseExecutionHostId(args.hostId)
      if (!parsedHost) {
        throw new Error(`Unsupported host: ${args.hostId}`)
      }
      if (parsedHost.kind === 'local' && args.kind === 'folder') {
        const { assertExistingLocalFolder } =
          await import('../../workspaces/catalog/existing-local-folder')
        await assertExistingLocalFolder(args.path, store)
      }
      const result =
        parsedHost.kind === 'local'
          ? await addLocalRepoFromPath(store, args.path, args.kind, args.displayName, {
              preserveExistingKind: true,
              keepFolderKind: true
            })
          : parsedHost.kind === 'ssh'
            ? {
                error: sshHostWithoutServerMessage(
                  getSshTargetRegistryStore()?.getTarget(parsedHost.targetId)?.label ??
                    parsedHost.targetId
                )
              }
            : {
                error:
                  'Runtime hosts must be set up through the runtime projectHostSetup.setupExistingFolder RPC.'
              }
      if ('error' in result) {
        throw new Error(result.error)
      }
      // Stored remotes may predate changes made in the checkout.
      const folderRemote =
        result.alreadyExisted || result.repo.gitRemoteIdentity === undefined
          ? await readCurrentGitRemoteIdentity(result.repo)
          : result.repo
      let aligned: ProjectHostSetupResult
      try {
        const repo = await linkImportedFolderToProject(
          () => store,
          result.repo,
          folderRemote,
          { ...args, hostId: getRepoExecutionHostId(result.repo) },
          metadata
        )
        aligned = buildProjectHostSetupResult(store, repo)
      } catch (err) {
        // Failed linking must not leave a newly registered repo or authorization root.
        if (!result.alreadyExisted) {
          rollbackUnclaimedRegistration(store, result.repo)
          invalidateAuthorizedRootsCache()
        }
        notifyReposChanged(mainWindow)
        throw err
      }
      invalidateAuthorizedRootsCache()
      notifyReposChanged(mainWindow)
      if (aligned.repo.linkedFolderProjectId) {
        runWorktreeChangeInvalidators(aligned.repo.id)
      }
      emitRepoAdded('folder_picker', result.alreadyExisted)
      if (result.alreadyExisted) {
        await prepareLocalWorktreeRootForRepo(store, aligned.repo)
      } else {
        // Only now: a failed link above deletes the new row without a removal tombstone.
        void restoreOrphanedChats(store, aligned.repo)
      }
      return aligned
    }
  )
}
