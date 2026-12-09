import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  claudeLaunchAccountId,
  type ClaudeHostFolders
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { antigravityQuotaFailure } from '../../../acp/acp-dialects/antigravity-quota-notice'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { agyCooldownKey, agyQuotaGroup } from '../../../antigravity/agy-quota-group'
import { agyTerminalIsForeign } from '../../../antigravity/agy-terminal-authority'
import { normalizeClaudeRuntimeSelection } from '../../../claude-accounts/selection/runtime-selection'
import {
  claudePooledUsageLimit,
  claudeStopFailureFact
} from '../../../claude/structured/journal/claude-usage-limits'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { readAgentPaneForeground } from './agent-pane-foreground-read'
import { resolveHostClaudePaneFolder } from './claude-host-account-switch'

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
    getClaudeAccountsSnapshot(): ClaudeHostFolders & { activeAccountId: string | null }
  }
  readonly store: () =>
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
}

const isLocalLivePty = (
  pty: RuntimePtyWorktreeRecord | undefined
): pty is RuntimePtyWorktreeRecord =>
  Boolean(pty?.connected && pty.connectionId === null && !pty.isWsl && !pty.wslDistro)

const liveSnapshotGuards = (rt: AutomaticTerminalRuntime, agent: 'claude' | 'antigravity') => ({
  ptyIds: function* (): Iterable<string> {
    for (const [ptyId, pty] of rt.ptysById) {
      if (isLocalLivePty(pty)) {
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
  rt: AutomaticTerminalRuntime
): AutomaticSwitchTerminalAdapter {
  let cachedKey: string | null = null
  let cachedSnapshot: (ClaudeHostFolders & { activeAccountId: string | null }) | null = null
  const getSnapshot = () => {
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
  const isTeam = (ptyId: string) => {
    const handle = rt.handleByPtyId.get(ptyId)
    return handle !== undefined && rt.claudeAgentTeams.holdsHandle(handle)
  }
  const toClaudePane = (pane: PaneRecord, paneKey: string): AutomaticSwitchTerminalPane => {
    const team = isTeam(pane.pty.ptyId)
    const cannotFollow = !pane.session || team
    return {
      agent: 'claude',
      pty: pane.pty,
      paneKey,
      session: pane.session,
      ...(cannotFollow ? { cannotFollow: true } : {})
    }
  }
  return {
    agents: ['claude'],
    resumes: true,
    limit: (row, now) => {
      const failure = row.mainAgent?.failure
      const at = row.mainAgent?.stateStartedAt ?? now
      if (failure?.error !== 'rate_limit' || claudePooledUsageLimit(failure.message ?? '', at)) {
        return null
      }
      const fact = claudeStopFailureFact(failure, at)
      return fact?.kind === 'usageLimitReached'
        ? fact.usageLimit?.resetsAt !== undefined
          ? { resetsAt: fact.usageLimit.resetsAt }
          : {}
        : null
    },
    hostAccount: () => {
      const host = getSnapshot()
      return claudeLaunchAccountId(host, host.activeAccountId)
    },
    paneForKey: (paneKey) => {
      const pty = rt.getPtyRecordForPaneKey?.(paneKey)
      const pane = isLocalLivePty(pty) ? rt.claudePaneOf(pty) : null
      return pane ? toClaudePane(pane, paneKey) : null
    },
    ...liveSnapshotGuards(rt, 'claude'),
    panes: async () => {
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
      const restarted = rt.restartedClaudePanes.get(pane.pty.ptyId)
      if (restarted) {
        return restarted.accountId
      }
      const row = rt.getAgentStatusRowsForPane(pane.paneKey).find((c) => c.agentType === 'claude')
      // A launch-seeded row without a restart note repeats the old transcript folder.
      if (row?.providerSessionOnly) {
        return undefined
      }
      const folder = resolveHostClaudePaneFolder(
        undefined,
        pane.session?.transcriptPath,
        rt.store()?.getSettings().claudeManagedAccounts ?? [],
        getSnapshot(),
        process.platform
      )
      return !folder || folder.kind === 'own-folder'
        ? undefined
        : folder.kind === 'system-default'
          ? null
          : folder.accountId
    },
    paneStillMoves: async (pane) => {
      const pty = rt.ptysById.get(pane.pty.ptyId)
      const current = pty?.connected ? rt.claudePaneOf(pty) : null
      if (
        !current ||
        !pane.session ||
        current.session?.id !== pane.session.id ||
        isTeam(pane.pty.ptyId)
      ) {
        return false
      }
      return (await readAgentPaneForeground(rt.ptyController(), pane.pty.ptyId, 'claude')) === true
    },
    noteRestarted: (ptyId, accountId, context) => {
      if (context?.previousPtyId) {
        rt.restartedClaudePanes.delete(context.previousPtyId)
      }
      if (context?.session) {
        rt.restartedClaudePanes.set(ptyId, { session: context.session, accountId })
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
    limit: (row, now) => {
      const msg = row.mainAgent?.outcome === 'failure' ? row.mainAgent.failure?.message : undefined
      const quota = msg ? antigravityQuotaFailure(msg, row.mainAgent?.stateStartedAt ?? now) : null
      return quota
        ? {
            ...(quota.usageLimit?.resetsAt !== undefined && {
              resetsAt: quota.usageLimit.resetsAt
            }),
            group: agyQuotaGroup(row.model)
          }
        : null
    },
    hostAccount: () => AGY_HOST_SELECTION.current(),
    isAccountSpent: (accountId, cooldowns, now) =>
      accountId !== null &&
      ((cooldowns?.[agyCooldownKey(accountId, 'all')] ?? 0) > now ||
        (cooldowns?.[agyCooldownKey(accountId, 'gemini')] ?? 0) > now ||
        (cooldowns?.[agyCooldownKey(accountId, '3p')] ?? 0) > now),
    paneForKey: (paneKey) => {
      const pty = rt.getPtyRecordForPaneKey?.(paneKey)
      const terminal = isLocalLivePty(pty) ? rt.agyTerminalOf(pty) : null
      return terminal ? toAgyPane(terminal, paneKey) : null
    },
    ...liveSnapshotGuards(rt, 'antigravity'),
    panes: async () => {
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
      return ok && noted.account !== '' ? noted.account : undefined
    },
    paneStillMoves: async (pane) => {
      const pty = rt.ptysById.get(pane.pty.ptyId)
      const terminal = pty?.connected ? rt.agyTerminalOf(pty) : null
      if (
        !terminal ||
        !pane.session ||
        terminal.session?.id !== pane.session.id ||
        (await agyTerminalIsForeign(pane.paneKey))
      ) {
        return false
      }
      const running = await rt.agyInFront(pane.pty.ptyId)
      if (running === false) {
        rt.forgetAgyInvocation(pane.pty.ptyId)
        explicitlyNotedPtyIds.delete(pane.pty.ptyId)
      }
      return running === true
    },
    noteRestarted: (ptyId, accountId, context) => {
      if (context?.previousPtyId) {
        rt.forgetAgyInvocation(context.previousPtyId)
        explicitlyNotedPtyIds.delete(context.previousPtyId)
      }
      rt.forgetAgyInvocation(ptyId)
      if (!accountId) {
        return
      }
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
