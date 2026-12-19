import type { GlobalSettings } from '../settings/global-settings-types'
import { folderWorkspaceKey, parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import { getManagedAccountDisplayName } from './managed-account-display-names'

export type SwitchProvider = 'claude' | 'codex' | 'antigravity'
export type LimitedAgent = {
  provider: SwitchProvider
  id: string
  cutId: string
  title: string
  workspaceId: string
  workspaceName: string
  spentAccountId: string | null
  spentAccountLabel: string
  eligible: boolean
}

export type LimitedAgentSwitch = {
  accountLabel: string
  switchedAt: number
  excludedOrchestrationWorkerCount: number
  agents: LimitedAgent[]
  action: 'none' | 'continue' | 'offer'
}

export function usageLimitedSwitch(input: {
  autoSwitchEnabled: boolean
  targetAccountUsable: boolean
  stoppedCount: number
}): LimitedAgentSwitch['action'] {
  if (!input.targetAccountUsable || input.stoppedCount === 0) {
    return 'none'
  }
  return input.autoSwitchEnabled ? 'continue' : 'offer'
}

export function limitedAgentLabels(
  provider: SwitchProvider,
  settings: Partial<
    Pick<
      GlobalSettings,
      'claudeManagedAccounts' | 'codexManagedAccounts' | 'managedAccountDisplayNames'
    >
  >,
  store: {
    getBots?: () => readonly { folderWorkspaceId: string; name: string }[]
    getFolderWorkspaces?: () => readonly { id: string; name: string }[]
    getWorktreeMeta: (id: string) => { displayName?: string } | undefined | null
  },
  agyLabel: (id: string) => string | null,
  fallback: (id: string) => string
) {
  const accounts =
    provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
  const emails = new Map<string, string>()
  for (const a of accounts ?? []) {
    emails.set(a.id, a.email)
  }
  const bots = new Map<string, string>(
    store.getBots?.().map((b) => [folderWorkspaceKey(b.folderWorkspaceId), b.name])
  )
  const folders = new Map(store.getFolderWorkspaces?.().map((f) => [f.id, f.name]))
  const names = new Map<string, string>()
  function account(id: string | null) {
    if (!id) {
      return 'System default'
    }
    if (provider === 'antigravity') {
      return agyLabel(id) ?? 'Antigravity'
    }
    return (
      getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, id) ??
      emails.get(id) ??
      (provider === 'claude' ? 'Claude' : 'Codex')
    )
  }
  function workspace(id: string) {
    if (!names.has(id)) {
      const scope = parseWorkspaceKey(id)
      const label =
        scope?.type === 'folder'
          ? folders.get(scope.folderWorkspaceId)
          : store.getWorktreeMeta(scope?.type === 'worktree' ? scope.worktreeId : id)?.displayName
      names.set(id, bots.get(id) || label || fallback(id))
    }
    return names.get(id)!
  }
  return { account, workspace, bots, disambiguate }
}

function disambiguate(agents: LimitedAgent[]) {
  const sources = new Map<string, string | null>()
  const conflicts = new Set<string>()
  for (const { spentAccountLabel: label, spentAccountId: id } of agents) {
    if (sources.has(label) && sources.get(label) !== id) {
      conflicts.add(label)
    }
    sources.set(label, id)
  }
  for (const row of agents) {
    if (conflicts.has(row.spentAccountLabel) && row.spentAccountId) {
      row.spentAccountLabel += ` (${row.spentAccountId})`
    }
  }
}
