import { normalizeAgentAccountPinUpdates } from '#shared/agent-accounts/agent-account-pin'
import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoHostTarget } from '../../../shared/repository/repo-host-identity'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { findRepoRowForHostScopedWrite } from '../../persistence/tracking-repos/repo-update-operations'
import { buildSetupAgentStartupHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'

import {
  type ExecutionHostId,
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { normalizeRepoBadgeColor } from '../../../shared/repository/appearance/repo-badge-color'
import { sanitizeRepoIcon } from '../../../shared/repository/appearance/repo-icon'
import {
  normalizeGhAccountBinding,
  type GhAccountBinding
} from '../../../shared/github/accounts/account-binding'

import { normalizeRepoSourceControlAiOverrides } from '../../../shared/source-control/ai/settings/source-control-ai-repo-settings'
import {
  normalizeCustomWorktreeVisibilitySources,
  normalizeWorktreeVisibilitySourcePreferences
} from '../../../shared/worktree/visibility/visibility-sources'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import { commitProvenRepoKindChange } from '../../workspaces/catalog/folder-repo-git-conversion'
import { normalizeDictationTerms } from '../../../shared/speech/dictation/dictation-dictionary'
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
        updates: Partial<
          Pick<
            Repo,
            | 'displayName'
            | 'badgeColor'
            | 'repoIcon'
            | 'upstream'
            | 'hookSettings'
            | 'editorFormatter'
            | 'worktreeBaseRef'
            | 'worktreeBasePath'
            | 'kind'
            | 'symlinkPaths'
            | 'dictationTerms'
            | 'issueSourcePreference'
            | 'forkSyncMode'
            | 'agentWorkspaceTrust'
            | 'externalWorktreeVisibilityPromptDismissedAt'
            | 'externalWorktreeInboxBaselinePaths'
            | 'importedExternalWorktreePaths'
            | 'customWorktreeVisibilitySources'
            | 'worktreeVisibilitySourcePreferences'
            | 'projectGroupId'
          >
        > & {
          projectGroupOrder?: number | null
          externalWorktreeVisibility?: Repo['externalWorktreeVisibility'] | null
          agentWorktreeVisibility?: Repo['agentWorktreeVisibility'] | null
          sourceControlAi?: Repo['sourceControlAi'] | null
          workspaceCleanupPolicy?: Repo['workspaceCleanupPolicy'] | null
          externalWorktreeDiscoverySuppressedAt?:
            | Repo['externalWorktreeDiscoverySuppressedAt']
            | null
          hiddenAt?: Repo['hiddenAt'] | null
          ghAccount?: GhAccountBinding | null
          claudeAccountId?: string | null
          codexAccountId?: string | null
          browserProfileId?: string | null
          setupAgentStartupPolicy?: SetupAgentStartupPolicy
          importedExternalWorktreePathsBase?: string[]
          forgottenWorktreePathsRestore?: string[]
        }
      }
    ): Promise<Repo | null> => {
      if (isWslMoveSourceHost(args.hostId)) {
        assertWslMoveProjectWritable(store, { repoId: args.repoId })
      }
      // Invalid preferences would silently resolve to auto; discard only the malformed field.
      const { setupAgentStartupPolicy, ...updates } = args.updates
      if (
        'issueSourcePreference' in updates &&
        updates.issueSourcePreference !== undefined &&
        updates.issueSourcePreference !== 'upstream' &&
        updates.issueSourcePreference !== 'origin' &&
        updates.issueSourcePreference !== 'auto'
      ) {
        delete updates.issueSourcePreference
      }
      if (
        'forkSyncMode' in updates &&
        updates.forkSyncMode !== undefined &&
        updates.forkSyncMode !== 'ask' &&
        updates.forkSyncMode !== 'safe-auto' &&
        updates.forkSyncMode !== 'off'
      ) {
        delete updates.forkSyncMode
      }
      // Null clears the binding; malformed values must not become account selections.
      if ('ghAccount' in updates) {
        if (updates.ghAccount == null) {
          updates.ghAccount = null
        } else {
          const normalized = normalizeGhAccountBinding(updates.ghAccount)
          if (!normalized) {
            delete updates.ghAccount
          } else {
            updates.ghAccount = normalized
          }
        }
      }
      normalizeAgentAccountPinUpdates(updates)
      // Worktree materialization trims each path; reject malformed arrays at the IPC boundary.
      if ('symlinkPaths' in updates && updates.symlinkPaths !== undefined) {
        const v = updates.symlinkPaths as unknown
        if (!Array.isArray(v) || !v.every((e) => typeof e === 'string')) {
          delete updates.symlinkPaths
        }
      }
      if ('dictationTerms' in updates) {
        const terms = normalizeDictationTerms(updates.dictationTerms)
        if (terms) {
          updates.dictationTerms = terms
        } else {
          delete updates.dictationTerms
        }
      }
      if ('worktreeBasePath' in updates && updates.worktreeBasePath !== undefined) {
        const v = updates.worktreeBasePath as unknown
        if (typeof v !== 'string') {
          delete updates.worktreeBasePath
        } else {
          updates.worktreeBasePath = v.trim() || undefined
        }
      }
      if ('repoIcon' in updates) {
        const repoIcon = sanitizeRepoIcon(updates.repoIcon)
        if (repoIcon === undefined) {
          delete updates.repoIcon
        } else {
          updates.repoIcon = repoIcon
        }
      }
      if ('badgeColor' in updates) {
        const badgeColor = normalizeRepoBadgeColor(updates.badgeColor)
        if (!badgeColor) {
          delete updates.badgeColor
        } else {
          updates.badgeColor = badgeColor
        }
      }
      if ('externalWorktreeVisibility' in updates && updates.externalWorktreeVisibility === null) {
        updates.externalWorktreeVisibility = undefined
      } else if (
        'externalWorktreeVisibility' in updates &&
        updates.externalWorktreeVisibility !== undefined &&
        updates.externalWorktreeVisibility !== 'hide' &&
        updates.externalWorktreeVisibility !== 'show'
      ) {
        delete updates.externalWorktreeVisibility
      }
      if (
        'agentWorktreeVisibility' in updates &&
        updates.agentWorktreeVisibility !== null &&
        updates.agentWorktreeVisibility !== undefined &&
        updates.agentWorktreeVisibility !== 'hide' &&
        updates.agentWorktreeVisibility !== 'show'
      ) {
        delete updates.agentWorktreeVisibility
      }
      if ('customWorktreeVisibilitySources' in updates) {
        const normalized = normalizeCustomWorktreeVisibilitySources(
          updates.customWorktreeVisibilitySources
        )
        if (!normalized) {
          delete updates.customWorktreeVisibilitySources
        } else {
          updates.customWorktreeVisibilitySources = normalized
        }
      }
      if ('worktreeVisibilitySourcePreferences' in updates) {
        const normalized = normalizeWorktreeVisibilitySourcePreferences(
          updates.worktreeVisibilitySourcePreferences
        )
        if (!normalized) {
          delete updates.worktreeVisibilitySourcePreferences
        } else {
          updates.worktreeVisibilitySourcePreferences = normalized
        }
      }
      if (
        'externalWorktreeVisibilityPromptDismissedAt' in updates &&
        updates.externalWorktreeVisibilityPromptDismissedAt !== undefined &&
        (typeof updates.externalWorktreeVisibilityPromptDismissedAt !== 'number' ||
          !Number.isFinite(updates.externalWorktreeVisibilityPromptDismissedAt))
      ) {
        delete updates.externalWorktreeVisibilityPromptDismissedAt
      }
      // Null clears discovery suppression across the transport.
      if (
        'externalWorktreeDiscoverySuppressedAt' in updates &&
        updates.externalWorktreeDiscoverySuppressedAt === null
      ) {
        updates.externalWorktreeDiscoverySuppressedAt = undefined
      } else if (
        'externalWorktreeDiscoverySuppressedAt' in updates &&
        updates.externalWorktreeDiscoverySuppressedAt !== undefined &&
        (typeof updates.externalWorktreeDiscoverySuppressedAt !== 'number' ||
          !Number.isFinite(updates.externalWorktreeDiscoverySuppressedAt))
      ) {
        delete updates.externalWorktreeDiscoverySuppressedAt
      }
      if ('hiddenAt' in updates && updates.hiddenAt === null) {
        updates.hiddenAt = undefined
      } else if (
        'hiddenAt' in updates &&
        updates.hiddenAt !== undefined &&
        (typeof updates.hiddenAt !== 'number' || !Number.isFinite(updates.hiddenAt))
      ) {
        delete updates.hiddenAt
      }
      for (const key of [
        'externalWorktreeInboxBaselinePaths',
        'importedExternalWorktreePaths',
        'importedExternalWorktreePathsBase',
        'forgottenWorktreePathsRestore'
      ] as const) {
        const value: unknown = updates[key]
        if (
          value !== undefined &&
          (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string'))
        ) {
          delete updates[key]
        }
      }
      // Null clears Source Control AI; retain the field as undefined for the store update.
      if ('sourceControlAi' in updates && updates.sourceControlAi === null) {
        updates.sourceControlAi = undefined
      } else if ('sourceControlAi' in updates && updates.sourceControlAi !== undefined) {
        const normalizedSourceControlAi = normalizeRepoSourceControlAiOverrides(
          updates.sourceControlAi
        )
        if (normalizedSourceControlAi === undefined) {
          delete updates.sourceControlAi
        } else {
          updates.sourceControlAi = normalizedSourceControlAi
        }
      }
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
