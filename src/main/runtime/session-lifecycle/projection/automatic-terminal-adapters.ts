import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  claudeLaunchAccountId,
  type ClaudeHostFolders
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import { nextAutomaticAccountSwitchState } from '../../../../shared/settings/host-owned-settings'
import { hostCooldownAccountKey } from '../../../providers/accounts/next-account-resolution'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { agyCooldownKey } from '../../../antigravity/agy-quota-group'
import { agyTerminalIsForeign } from '../../../antigravity/agy-terminal-authority'
import { normalizeClaudeRuntimeSelection } from '../../../claude-accounts/selection/runtime-selection'
import {
  detectAntigravityTerminalUsageLimit,
  detectClaudeTerminalUsageLimit
} from '../../terminal/recovery/terminal-usage-limit-detect'
import { warmTerminalPaneAccounts } from '../../terminal/identity/terminal-pane-account-registry'
import {
  isLocalLivePty,
  liveTerminalSnapshotGuards,
  type PersistedPaneAccountOps
} from '../../terminal/identity/terminal-pane-account-match'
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
            | 'accountCooldowns'
          >
        >
        updateSettings?(patch: Pick<GlobalSettings, 'accountCooldowns'>): void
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
  readonly persistedPaneAccounts?: PersistedPaneAccountOps
}

export function createClaudeAutomaticTerminalAdapter(
  rt: AutomaticTerminalRuntime
): AutomaticSwitchTerminalAdapter {
  let cachedKey: string | null = null
  let cachedSnapshot: (ClaudeHostFolders & { activeAccountId: string | null }) | null = null
  const getSnapshot = () => {
    const settings = rt.store()?.getSettings()
    const key = `${rt.getClaudeSelectionEpoch()}:${settings ? (normalizeClaudeRuntimeSelection(settings).host ?? '') : ''}`
    if (cachedSnapshot && cachedKey === key) {
      return cachedSnapshot
    }
    cachedKey = key
    return (cachedSnapshot = rt.accounts.getClaudeAccountsSnapshot())
  }
  const isTeam = (ptyId: string) => {
    const h = rt.handleByPtyId.get(ptyId)
    return h !== undefined && rt.claudeAgentTeams.holdsHandle(h)
  }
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
    noteOffHostLimit: (accountId, resetAt, now) => {
      const store = rt.store()
      if (!store?.updateSettings) {
        return
      }
      const settings = store.getSettings()
      const key = hostCooldownAccountKey('claude', accountId)
      if ((settings.accountCooldowns?.claude?.[key] ?? 0) < resetAt) {
        const { accountCooldowns } = nextAutomaticAccountSwitchState(
          settings,
          'claude',
          key,
          resetAt,
          [],
          now
        )
        store.updateSettings({ accountCooldowns })
      }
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
    ...liveTerminalSnapshotGuards(rt, 'claude'),
    panes: async () => {
      await warmTerminalPaneAccounts()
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
        rt
          .getAgentStatusRowsForPane(pane.paneKey)
          .some((c) => c.agentType === 'claude' && c.providerSessionOnly)
      ) {
        return undefined
      }
      const f = resolveHostClaudePaneFolder(
        undefined,
        pane.session?.transcriptPath,
        rt.store()?.getSettings().claudeManagedAccounts ?? [],
        getSnapshot(),
        process.platform
      )
      return !f || f.kind === 'own-folder'
        ? undefined
        : f.kind === 'system-default'
          ? null
          : f.accountId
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
    hostAccount: () => AGY_HOST_SELECTION.current(),
    isAccountSpent: (accountId, cooldowns, now) =>
      accountId !== null &&
      (['all', 'gemini', '3p'] as const).some(
        (g) => (cooldowns?.[agyCooldownKey(accountId, g)] ?? 0) > now
      ),
    paneForKey: (paneKey) => {
      const pty = rt.getPtyRecordForPaneKey?.(paneKey)
      const terminal = isLocalLivePty(pty) ? rt.agyTerminalOf(pty) : null
      return terminal ? toAgyPane(terminal, paneKey) : null
    },
    ...liveTerminalSnapshotGuards(rt, 'antigravity'),
    panes: async () => {
      await Promise.all([warmTerminalPaneAccounts(), rt.agyPanePlans().catch(() => {})])
      for (const ptyId of new Set([...rt.agyTerminalNotes.keys(), ...explicitlyNotedPtyIds])) {
        if (!rt.ptysById.get(ptyId)?.connected) {
          rt.forgetAgyInvocation(ptyId)
          explicitlyNotedPtyIds.delete(ptyId)
        } else if (!rt.agyTerminalNotes.has(ptyId)) {
          explicitlyNotedPtyIds.delete(ptyId)
        }
      }
      return rt.snapshotAgyHostPtys().flatMap((pty) => {
        const t = pty.connected ? rt.agyTerminalOf(pty) : null
        const k = t ? rt.paneOfPty(pty).paneKey : null
        return t && k ? [toAgyPane(t, k)] : []
      })
    },
    paneAccount: (pane) => {
      const id = pane.pty.ptyId
      const n = rt.agyTerminalNotes.get(id)
      if (
        n &&
        !n.inferred &&
        (explicitlyNotedPtyIds.has(id) || !rt.isReattachedPty(pane.pty)) &&
        n.account !== ''
      ) {
        return n.account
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
