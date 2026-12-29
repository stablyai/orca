import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoHostTarget } from '../../../shared/repository/repo-host-identity'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  sanitizeRepoUpdate,
  type RepoUpdate
} from '../../../shared/rpc-contract/projects/repo-update'
import { findRepoRowForHostScopedWrite } from '../../persistence/tracking-repos/repo-update-operations'
import { buildSetupAgentStartupHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'

import {
  type ExecutionHostId,
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import { commitProvenRepoKindChange } from '../../workspaces/catalog/folder-repo-git-conversion'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { assertRepoAccountPinUpdates } from '../../providers/accounts/workspace-account-pin'
import { notifyReposChanged } from '../../runtime/events/repos-changed-notification'
import {
  assertWslMoveProjectWritable,
  isWslMoveSourceHost
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'

export function registerRepoUpdateHandler(
  mainWindow: BrowserWindow | null,
  store: Store,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle(
    'repos:update',
    async (
      _event,
      args: {
        repoId: string
        hostId?: ExecutionHostId
        updates: RepoUpdate
      }
    ): Promise<Repo | null> => {
      if (isWslMoveSourceHost(args.hostId)) {
        assertWslMoveProjectWritable(store, { repoId: args.repoId })
      }
      const { setupAgentStartupPolicy, ...updates } = sanitizeRepoUpdate(args.updates)
      const hostId = args.hostId ? normalizeExecutionHostId(args.hostId) : null
      if (args.hostId && !hostId) {
        return null
      }
      // ID-only callers retain legacy first-match behavior.
      const target: RepoHostTarget | undefined = hostId
        ? { id: args.repoId, executionHostId: hostId }
        : store.getRepo(args.repoId)
      if (!target) {
        return null
      }
      const host = getRepoExecutionHostId(target)
      const write = (proven: Pick<Repo, 'folderUpgradeGitRootPath'>): Repo | null => {
        // Judged at the write, after the kind change's await, so a removal meanwhile is caught.
        assertRepoAccountPinUpdates(host, updates, store.getRepoForHost(target.id, host))
        if (isWslMoveSourceHost(args.hostId)) {
          assertWslMoveProjectWritable(store, { repoId: args.repoId })
        }
        if (!setupAgentStartupPolicy) {
          return store.updateRepo(target, { ...updates, ...proven })
        }
        // The lookup the write uses: a miss in any other would replace the row's scripts with defaults.
        const saved = findRepoRowForHostScopedWrite(
          store.getRepos(),
          target.id,
          getRepoExecutionHostId(target)
        )
        if (!saved) {
          return null
        }
        const hookSettings = buildSetupAgentStartupHookSettings(
          updates.hookSettings ?? saved.hookSettings,
          setupAgentStartupPolicy
        )
        return store.updateRepo(target, { ...updates, hookSettings, ...proven })
      }
      let updated: Repo | null
      if (updates.kind === 'git') {
        const targetHostId = getRepoExecutionHostId(target)
        const row = store
          .getRepos()
          .find((repo) => repo.id === target.id && getRepoExecutionHostId(repo) === targetHostId)
        updated =
          row && isFolderRepo(row) ? await commitProvenRepoKindChange(store, row, write) : write({})
      } else {
        updated = write({})
      }
      if (updated) {
        if ('worktreeBasePath' in updates) {
          void prepareLocalWorktreeRootForRepo(store, updated)
          invalidateAuthorizedRootsCache()
        }
        notifyReposChanged(mainWindow)
      }
      return updated
    }
  )
}
