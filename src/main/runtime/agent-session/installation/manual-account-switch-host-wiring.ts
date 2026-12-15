import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  chatPaneKey,
  chatPaneKeySessionId
} from '../../../../shared/agent-session/view/chat-pane-address'
import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  ManualAccountSwitchHandler,
  type LiveManualSwitchChat
} from '../../../providers/accounts/manual-account-switch-handler'
import type { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import {
  isAgentPaneIdlePhase,
  type SinglePaneAccountMoveDeps
} from '../../session-lifecycle/projection/single-pane-account-move'
import type { TerminalRunFactsRegister } from '../../terminal/lifecycle/terminal-run-facts'

const ALIASES: Readonly<Record<AutomaticAccountSwitchProvider, readonly string[]>> = {
  claude: ['claude'],
  codex: ['codex'],
  antigravity: ['antigravity'],
  opencode: ['opencode', 'opencode2'],
  devin: []
}

export function createHostManualAccountSwitchHandler(
  rt: {
    requireStore: () => {
      getSettings: () => Readonly<Record<string, unknown>>
      updateSettings?: (patch: Record<string, unknown>) => void
    }
    terminalRunFacts: Pick<
      TerminalRunFactsRegister,
      'readLastTypedInputAt' | 'readHeldMailNoticeAt' | 'readTypedInputRevision'
    >
    getAgentStatusRowsForPane: (paneKey: string) => readonly AgentStatusIpcPayload[]
    agentTransitions: Pick<AgentTransitionDetector, 'subscribe' | 'phaseOf'>
  },
  adapters: ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>,
  paneMover: AutomaticPaneMover,
  basePaneMoveDeps: SinglePaneAccountMoveDeps
): ManualAccountSwitchHandler {
  const paneMoveDeps: SinglePaneAccountMoveDeps = {
    ...basePaneMoveDeps,
    readStatusRow: (k, a) => rt.getAgentStatusRowsForPane(k).find((r) => r.agentType === a) ?? null,
    readLastTypedInputAt: (id) => rt.terminalRunFacts.readLastTypedInputAt(id),
    readHeldMailNoticeAt: (id) => rt.terminalRunFacts.readHeldMailNoticeAt(id),
    readTypedInputRevision: (id) => rt.terminalRunFacts.readTypedInputRevision(id)
  }
  const hasLimitRow = (paneKey: string, provider?: AutomaticAccountSwitchProvider) => {
    const now = Date.now()
    const list = provider ? [adapters.get(provider)] : [...adapters.values()]
    return rt
      .getAgentStatusRowsForPane(paneKey)
      .some((row) =>
        list.some(
          (a) =>
            a?.terminal?.agents.some((ag) => ag === row.agentType) &&
            Boolean(a.terminal.limit?.(row, now))
        )
      )
  }
  const handler = new ManualAccountSwitchHandler({
    readRawSettings: () => rt.requireStore().getSettings(),
    savePreference: (patch) => rt.requireStore().updateSettings?.(patch),
    terminalAdapter: (p) => adapters.get(p)?.terminal,
    currentHostAccount: (p) => adapters.get(p)?.terminal?.hostAccount() ?? null,
    paneMoveDeps,
    holders: paneMover.holderStore,
    isWorkerPane: (k) =>
      rt.getAgentStatusRowsForPane(k).some((r) => Boolean(r.orchestration?.dispatchId)),
    isLimitedPane: (k) => hasLimitRow(k),
    listLiveOffAccountChats: async (provider, targetAccountId) => {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return []
      }
      const out: LiveManualSwitchChat[] = []
      for (const sessionId of host.loadedSessionIds()) {
        const agent = host.sessionAgent(sessionId)
        const rec = host.deps.store.getRecord(sessionId)
        const fence = rec?.lease.runtimeFence
        if (
          !agent ||
          !ALIASES[provider].includes(agent) ||
          !host.agentRunning(sessionId) ||
          fence === undefined
        ) {
          continue
        }
        const launched =
          provider === 'antigravity'
            ? (host.reads.childAccountKey(sessionId) ?? rec?.launchedAccount?.accountId ?? null)
            : (rec?.launchedAccount?.accountId ?? null)
        if (launched === targetAccountId) {
          continue
        }
        const paneKey = chatPaneKey(sessionId)
        out.push({
          sessionId,
          fence,
          isWorker: host.deps.adapter.holdsDispatch?.(sessionId) === true,
          isAlreadyLimited:
            rec?.usageLimitContinueCancel === undefined && hasLimitRow(paneKey, provider),
          isBusy: rt.getAgentStatusRowsForPane(paneKey).some((r) => r.state === 'working')
        })
      }
      return out
    },
    releaseChatOffAccount: async (id, committed) =>
      getStructuredAgentSessionHost()?.releaseOffAccount(id, committed) ?? 'skipped',
    isChatFenceLive: (id, fence) => {
      const host = getStructuredAgentSessionHost()
      return Boolean(
        host?.agentRunning(id) && host.deps.store.getRecord(id)?.lease.runtimeFence === fence
      )
    },
    recoverAlreadyLimitedChat: async (id) => {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return false
      }
      const ulc: {
        dispose: () => void
        wakeMovedSessions?: (ids: readonly string[]) => Promise<readonly string[]>
      } = host.usageLimitContinue
      if (typeof ulc.wakeMovedSessions === 'function') {
        return (await ulc.wakeMovedSessions([id])).includes(id)
      }
      return (await host.releaseOffAccount(id, () => true)) === 'released'
    }
  })
  rt.agentTransitions.subscribe((c) => {
    if (isAgentPaneIdlePhase(c.kind === 'moved' ? c.to : c.phase)) {
      void handler.onPaneSafeEdge(c.paneKey)
      const chatId = chatPaneKeySessionId(c.paneKey)
      if (chatId) {
        void handler.onChatSettled(chatId)
      }
    }
  })
  return handler
}
