import type { ClaudeHostFolders } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { normalizeClaudeRuntimeSelection } from '../../../claude-accounts/selection/runtime-selection'

export type ClaudeHostSnapshot = ClaudeHostFolders & { activeAccountId: string | null }

export type ClaudeHostSettingsStore = () =>
  | {
      getSettings(): Partial<
        Pick<
          GlobalSettings,
          | 'activeClaudeManagedAccountId'
          | 'activeClaudeManagedAccountIdsByRuntime'
          | 'claudeManagedAccounts'
        >
      >
    }
  | undefined

type ClaudeHostSnapshotSource = {
  readonly getClaudeSelectionEpoch: () => number
  readonly accounts: { getClaudeAccountsSnapshot(): ClaudeHostSnapshot }
  readonly store: ClaudeHostSettingsStore
}

export function createClaudeHostSnapshotReader(
  rt: ClaudeHostSnapshotSource
): () => ClaudeHostSnapshot {
  let cachedKey: string | null = null
  let cachedSnapshot: ClaudeHostSnapshot | null = null
  return () => {
    // Why the saved selection too: a switch that keeps running sessions bumps no epoch.
    const settings = rt.store()?.getSettings()
    const host = settings ? normalizeClaudeRuntimeSelection(settings).host : null
    const key = `${rt.getClaudeSelectionEpoch()}:${host ?? ''}`
    if (cachedSnapshot && cachedKey === key) {
      return cachedSnapshot
    }
    cachedKey = key
    cachedSnapshot = rt.accounts.getClaudeAccountsSnapshot()
    return cachedSnapshot
  }
}
