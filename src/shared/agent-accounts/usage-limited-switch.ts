import type { GlobalSettings } from '../settings/global-settings-types'
import { getProviderDisplayName } from '../agent-usage/display/usage-provider-windows'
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

/** What a host answers about moving the sessions left on other accounts after a pick. */
export type SessionMoveReply =
  | { action: 'none' }
  | {
      action: 'offer'
      offerId: string
      accountLabel: string
      count: number
      liveCount: number
      /** Of the live ones, those at work that moving interrupts. Older hosts leave it out. */
      workingCount?: number
      terminalCount?: number
    }
  | { action: 'admitted' }
  /** `skipped` counts sessions by reason: `stopped` by the move, `unconfirmed` whether it
   *  goes on, and for every other reason still on another account. */
  | { action: 'progress'; done: boolean; skipped: Partial<Record<string, number>> }

export type AgentHeldForUnsentTextEvent = { agent: string; worktreeId: string }

export type LimitedAgentSwitch = {
  accountLabel: string
  switchedAt: number
  agents: LimitedAgent[]
  action: 'none' | 'continue' | 'offer'
}

export function limitedAgentLabels(
  provider: SwitchProvider,
  settings: Pick<
    Partial<GlobalSettings>,
    'claudeManagedAccounts' | 'codexManagedAccounts' | 'managedAccountDisplayNames'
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
  const emails = new Map<string, string>(accounts?.map((a) => [a.id, a.email] as const))
  const bots = new Map<string, string>(
    store.getBots?.().map((b) => [folderWorkspaceKey(b.folderWorkspaceId), b.name])
  )
  const folders = new Map(store.getFolderWorkspaces?.().map((f) => [f.id, f.name]))
  const names = new Map<string, string>()
  function account(id: string | null) {
    if (!id) {
      return provider === 'antigravity'
        ? 'System default'
        : `${getProviderDisplayName(provider)} CLI login`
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
  for (const { spentAccountLabel: label, spentAccountId: id } of agents) {
    sources.set(label, sources.has(label) && sources.get(label) !== id ? null : id)
  }
  for (const row of agents) {
    if (row.spentAccountId && sources.get(row.spentAccountLabel) !== row.spentAccountId) {
      row.spentAccountLabel += ` (${row.spentAccountId})`
    }
  }
}
