import {
  offHostLimitRecorder,
  type CooldownStore
} from '../../terminal/recovery/terminal-usage-limit-cooldown'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  claudeLaunchAccountId,
  claudeTranscriptConfigDir,
  resolveClaudePaneFolder
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { isAgyAccountCoolingDown } from '../../../antigravity/agy-quota-group'
import { agyTerminalIsForeign } from '../../../antigravity/agy-terminal-authority'
import { normalizeClaudeRuntimeSelection } from '../../../claude-accounts/selection/runtime-selection'
import {
  detectAntigravityTerminalUsageLimit,
  detectClaudeTerminalUsageLimit
} from '../../terminal/recovery/terminal-usage-limit-detect'
import { warmTerminalPaneAccounts } from '../../terminal/identity/terminal-pane-account-registry'
import * as paneAccounts from '../../terminal/identity/terminal-pane-account-match'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { readAgentPaneForeground } from './agent-pane-foreground-read'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'

type PaneRecord = { pty: RuntimePtyWorktreeRecord; session: AgentProviderSessionMetadata | null }
type RestartedClaudeEntry = {
  session: AgentProviderSessionMetadata
  accountId: string | null | undefined
}
type AgyNote = { account: string; conversationId: string | null; exit: () => void; inferred?: true }

export type AutomaticTerminalRuntime = {
  readonly ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  readonly ptyController: () => RuntimePtyController | null
  readonly restartedClaudePanes: Map<string, RestartedClaudeEntry>
  readonly getClaudeSelectionEpoch: () => number
  readonly agyTerminalNotes: Map<string, AgyNote>
  readonly agyPanePlans: () => Promise<unknown>
  readonly handleByPtyId: ReadonlyMap<string, string>
  readonly claudeAgentTeams: { holdsHandle(handle: string): boolean }
  readonly accounts: {
    getClaudeAccountsSnapshot(mode?: 'folders'): ClaudeRateLimitAccountsState
  }
  readonly store: () =>
    | CooldownStore<
        Partial<
          Pick<
            GlobalSettings,
            | 'activeClaudeManagedAccountId'
            | 'activeClaudeManagedAccountIdsByRuntime'
            | 'claudeManagedAccounts'
          >
        >
      >
    | undefined
  isReattachedPty(pty: RuntimePtyWorktreeRecord): boolean
  getPtyRecordForPaneKey?(paneKey: string): RuntimePtyWorktreeRecord | undefined
  paneOfPty(pty: RuntimePtyWorktreeRecord | undefined): { paneKey: string | null }
  listClaudePanes(): readonly PaneRecord[]
  snapshotAgyHostPtys(): readonly RuntimePtyWorktreeRecord[]
  claudePaneOf(pty: RuntimePtyWorktreeRecord): PaneRecord | null
  getAgentStatusRowsForPane(paneKey: string): readonly AgentStatusIpcPayload[]
  getAgentStatusRowsForSessionId?(sessionId: string): readonly AgentStatusIpcPayload[]
  agyTerminalOf(pty: RuntimePtyWorktreeRecord): PaneRecord | null
  agyInFront(ptyId: string): Promise<boolean | 'unchecked' | 'team'>
  forgetAgyInvocation(ptyId: string): void
  readonly persistedPaneAccounts?: paneAccounts.PersistedPaneAccountOps
}

export const liveSnapshotGuards = (
  rt: Pick<AutomaticTerminalRuntime, 'ptysById' | 'getAgentStatusRowsForSessionId'>,
  agent: 'claude' | 'antigravity' | 'codex',
  excludePty?: (id: string) => boolean
) => ({
  ptyIds: function* (): Iterable<string> {
    for (const [ptyId, pty] of rt.ptysById) {
      if (paneAccounts.isLocalLivePty(pty) && !excludePty?.(ptyId)) {
        yield ptyId
      }
    }
  },
  ...(rt.getAgentStatusRowsForSessionId
    ? {
        sessionRowPaneKeys: (sessionId: string): string[] =>
          rt.getAgentStatusRowsForSessionId!(sessionId)
            .filter((row) => row.agentType === agent && row.providerSession?.id === sessionId)
            .map((row) => row.paneKey)
      }
    : {})
})

export function createClaudeAutomaticTerminalAdapter(
  rt: AutomaticTerminalRuntime,
  accountRevision?: () => number,
  hasRecoveredAfter?: (key: string, since: number) => boolean
): AutomaticSwitchTerminalAdapter {
  let cachedKey: string | null = null
  let cachedSnapshot: ClaudeRateLimitAccountsState | null = null
  let foldersOnly = false
  const getSnapshot = (mode?: 'folders') => {
    const settings = rt.store()?.getSettings()
    const key = `${rt.getClaudeSelectionEpoch()}:${settings ? (normalizeClaudeRuntimeSelection(settings).host ?? '') : ''}`
    if (cachedSnapshot && cachedKey === key && (mode || !foldersOnly)) {
      return cachedSnapshot
    }
    cachedSnapshot = rt.accounts.getClaudeAccountsSnapshot(mode)
    foldersOnly = mode === 'folders'
    cachedKey = key
    return cachedSnapshot
  }
  const isTeam = (ptyId: string) =>
    rt.handleByPtyId.has(ptyId) && rt.claudeAgentTeams.holdsHandle(rt.handleByPtyId.get(ptyId)!)
  const toClaudePane = (pane: PaneRecord, paneKey: string): AutomaticSwitchTerminalPane => ({
    agent: 'claude',
    pty: pane.pty,
    paneKey,
    session: pane.session,
    ...(!pane.session || isTeam(pane.pty.ptyId) ? { cannotFollow: true } : {})
  })
  return {
    agents: ['claude'],
    resumes: true,
    limit: detectClaudeTerminalUsageLimit,
    noteOffHostLimit: offHostLimitRecorder(rt.store, 'claude', hasRecoveredAfter),
    accountRevision,
    hostAccount: () => {
      const host = getSnapshot()
      return claudeLaunchAccountId(host, host.activeAccountId)
    },
    paneForKey: (paneKey) => {
      const pty = rt.getPtyRecordForPaneKey?.(paneKey)
      const pane = paneAccounts.isLocalLivePty(pty) ? rt.claudePaneOf(pty) : null
      return pane ? toClaudePane(pane, paneKey) : null
    },
    isPinnedPane: (key) => paneAccounts.isPinnedClaudePty(rt.getPtyRecordForPaneKey?.(key)),
    ...(rt.persistedPaneAccounts && { warm: warmTerminalPaneAccounts }),
    ...liveSnapshotGuards(rt, 'claude'),
    panes: async () => {
      await (rt.persistedPaneAccounts && warmTerminalPaneAccounts())
      for (const ptyId of rt.restartedClaudePanes.keys()) {
        if (!rt.ptysById.get(ptyId)?.connected) {
          rt.restartedClaudePanes.delete(ptyId)
        }
      }
      return rt.listClaudePanes().flatMap((pane) => {
        const paneKey = rt.paneOfPty(pane.pty).paneKey
        return paneKey ? [toClaudePane(pane, paneKey)] : []
      })
    },
    paneAccount: (pane) => {
      const persisted = rt.persistedPaneAccounts?.match('claude', pane)
      if (persisted?.matched || persisted?.hasRecord) {
        return persisted.matched ? persisted.accountId : undefined
      }
      const restarted = rt.restartedClaudePanes.get(pane.pty.ptyId)
      if (restarted) {
        return restarted.accountId
      }
      if (
        !claudeTranscriptConfigDir(pane.session?.transcriptPath) ||
        rt
          .getAgentStatusRowsForPane(pane.paneKey)
          .some((c) => c.agentType === 'claude' && c.providerSessionOnly)
      ) {
        return undefined
      }
      const f = resolveClaudePaneFolder(
        pane.session?.transcriptPath,
        rt.store()?.getSettings().claudeManagedAccounts ?? [],
        getSnapshot('folders'),
        process.platform
      )
      return f?.kind === 'account' ? f.accountId : f?.kind === 'system-default' ? null : undefined
    },
    paneStillMoves: async (pane) => {
      const pty = rt.ptysById.get(pane.pty.ptyId)
      const cur = pty?.connected ? rt.claudePaneOf(pty) : null
      return (
        Boolean(
          cur && pane.session && cur.session?.id === pane.session.id && !isTeam(pane.pty.ptyId)
        ) && (await readAgentPaneForeground(rt.ptyController(), pane.pty.ptyId, 'claude')) === true
      )
    },
    noteRestarted: (ptyId, accountId, context) => {
      if (context?.previousPtyId) {
        rt.restartedClaudePanes.delete(context.previousPtyId)
        rt.persistedPaneAccounts?.forget(context.previousPtyId)
      }
      if (context?.session) {
        rt.restartedClaudePanes.set(ptyId, { session: context.session, accountId })
        rt.persistedPaneAccounts?.note('claude', ptyId, accountId, context.session.id)
      }
    }
  }
}

export function createAntigravityAutomaticTerminalAdapter(
  rt: AutomaticTerminalRuntime
): AutomaticSwitchTerminalAdapter {
  const explicitlyNotedPtyIds = new Set<string>()
  const toAgyPane = (terminal: PaneRecord, paneKey: string): AutomaticSwitchTerminalPane => ({
    agent: 'antigravity',
    pty: terminal.pty,
    paneKey,
    session: terminal.session,
    ...(!terminal.session ? { cannotFollow: true } : {})
  })
  return {
    agents: ['antigravity'],
    resumes: true,
    limit: detectAntigravityTerminalUsageLimit,
    accountRevision: () => AGY_HOST_SELECTION.selectionRevision(),
    hostAccount: () => AGY_HOST_SELECTION.current(),
    noteOffHostLimit: offHostLimitRecorder(rt.store, 'antigravity'),
    isAccountSpent: (accountId, cooldowns, now, group) =>
      !!accountId &&
      isAgyAccountCoolingDown(
        cooldowns,
        accountId,
        group === 'gemini' || group === '3p' ? group : 'all',
        now
      ),
    paneForKey: (paneKey) => {
      const pty = rt.getPtyRecordForPaneKey?.(paneKey)
      const terminal = paneAccounts.isLocalLivePty(pty) ? rt.agyTerminalOf(pty) : null
      return terminal ? toAgyPane(terminal, paneKey) : null
    },
    ...(rt.persistedPaneAccounts && { warm: warmTerminalPaneAccounts }),
    ...liveSnapshotGuards(rt, 'antigravity'),
    panes: async () => {
      await (rt.persistedPaneAccounts && warmTerminalPaneAccounts())
      await rt.agyPanePlans().catch(() => {})
      for (const ptyId of new Set([...rt.agyTerminalNotes.keys(), ...explicitlyNotedPtyIds])) {
        if (!rt.ptysById.get(ptyId)?.connected) {
          rt.forgetAgyInvocation(ptyId)
          explicitlyNotedPtyIds.delete(ptyId)
        } else if (!rt.agyTerminalNotes.has(ptyId)) {
          explicitlyNotedPtyIds.delete(ptyId)
        }
      }
      return rt.snapshotAgyHostPtys().flatMap((pty) => {
        const terminal = pty.connected ? rt.agyTerminalOf(pty) : null
        const paneKey = terminal ? rt.paneOfPty(pty).paneKey : null
        return terminal && paneKey ? [toAgyPane(terminal, paneKey)] : []
      })
    },
    paneAccount: (pane) => {
      const id = pane.pty.ptyId
      const noted = rt.agyTerminalNotes.get(id)
      const ok =
        noted && !noted.inferred && (explicitlyNotedPtyIds.has(id) || !rt.isReattachedPty(pane.pty))
      if (ok && noted.account !== '') {
        return noted.account
      }
      const p = rt.persistedPaneAccounts?.match('antigravity', pane)
      return p?.matched && p.accountId ? p.accountId : undefined
    },
    paneStillMoves: async (pane) => {
      const pty = rt.ptysById.get(pane.pty.ptyId)
      const terminal = pty?.connected ? rt.agyTerminalOf(pty) : null
      if (!terminal || !pane.session || terminal.session?.id !== pane.session.id) {
        return false
      }
      if (await agyTerminalIsForeign(pane.paneKey)) {
        rt.persistedPaneAccounts?.forget(pane.pty.ptyId)
        return false
      }
      const running = await rt.agyInFront(pane.pty.ptyId)
      if (running === false) {
        rt.forgetAgyInvocation(pane.pty.ptyId)
        rt.persistedPaneAccounts?.forget(pane.pty.ptyId)
        explicitlyNotedPtyIds.delete(pane.pty.ptyId)
      }
      return running === true
    },
    noteRestarted: (ptyId, accountId, context) => {
      if (context?.previousPtyId) {
        rt.forgetAgyInvocation(context.previousPtyId)
        rt.persistedPaneAccounts?.forget(context.previousPtyId)
        explicitlyNotedPtyIds.delete(context.previousPtyId)
      }
      rt.forgetAgyInvocation(ptyId)
      if (!accountId) {
        rt.persistedPaneAccounts?.forget(ptyId)
        return
      }
      rt.persistedPaneAccounts?.note('antigravity', ptyId, accountId, context?.session?.id)
      explicitlyNotedPtyIds.add(ptyId)
      const release = AGY_HOST_SELECTION.track(accountId)
      const exit = () => (explicitlyNotedPtyIds.delete(ptyId), release())
      rt.agyTerminalNotes.set(ptyId, {
        account: accountId,
        conversationId: context?.session?.id ?? null,
        exit
      })
    }
  }
}
