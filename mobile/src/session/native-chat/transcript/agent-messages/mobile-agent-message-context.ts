import { sessionWorkerAddressedActivity } from '../../../../../../src/shared/orchestration-session-workers'
import { parseOrcaSessionAddress } from '../../../../../../src/shared/agent-session/identity/orca-session-address'
import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  agentMessageSavedKind,
  agentMessageSavedName,
  agentMessageShownName,
  resolveAgentMessageSenderName,
  agentMessageSenderView,
  type AgentMessageSenderView
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { resolveMobileTerminalTabAgentId } from '../../../tabs/mobile-terminal-tab-agent'
import { agentDotState } from '../../../../worktree/agent-lineage/agent-row-display'

type Sender = AgentMessageSource['senders'][number]
type TerminalIdentity = { handle: string; agentIdentity?: string }
const EMPTY_VIEW: AgentMessageSenderView = Object.freeze({})
const senderSession = (sender: Sender | undefined) =>
  sender?.party.orcaSessionId ?? parseOrcaSessionAddress(sender?.party.address)
const senderKey = (sender: Sender | undefined) =>
  senderSession(sender)
    ? `chat:${senderSession(sender)}`
    : `terminal:${sender?.party.terminalHandle ?? ''}`

export function createMobileAgentMessageSource() {
  let tabs: readonly MobileSessionTab[] | undefined
  let terminals: readonly TerminalIdentity[] | undefined
  let identities = new Map<string, string | undefined>()
  let indexed = new Map<
    string,
    { tab: MobileSessionTab; agentType: AgentMessageSenderView['agentType'] }
  >()
  let now = 0
  const views = new WeakMap<Sender, AgentMessageSenderView>()
  const listeners = new Set<() => void>()
  return {
    update(
      nextTabs: readonly MobileSessionTab[],
      nextTerminals: readonly TerminalIdentity[],
      nextNow: number
    ) {
      if (terminals !== nextTerminals) {
        identities = new Map(
          nextTerminals.map((terminal) => [terminal.handle, terminal.agentIdentity])
        )
      }
      if (tabs !== nextTabs || terminals !== nextTerminals) {
        indexed = new Map()
        for (const tab of nextTabs) {
          if (tab.type === 'agent-session') {
            indexed.set(`chat:${tab.sessionId}`, { tab, agentType: tab.agent })
          } else if (tab.type === 'terminal' && tab.terminal) {
            indexed.set(`terminal:${tab.terminal}`, {
              tab,
              agentType:
                resolveMobileTerminalTabAgentId(tab, identities.get(tab.terminal)) ?? undefined
            })
          }
        }
      }
      if (tabs === nextTabs && terminals === nextTerminals && now === nextNow) {
        return
      }
      tabs = nextTabs
      terminals = nextTerminals
      now = nextNow
      listeners.forEach((notify) => notify())
    },
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
      }
    },
    name(sender: Sender): string | null {
      const tab = indexed.get(senderKey(sender))?.tab
      return resolveAgentMessageSenderName({
        localChat: tab?.type === 'agent-session',
        botName: sender.bot ? agentMessageSavedName(sender) : null,
        customLabel: tab?.title,
        snapshotName: sender.name,
        tabLabel: tab?.title,
        address: sender.party.address
      })
    },
    view(sender: Sender | undefined): AgentMessageSenderView {
      if (!sender) {
        return EMPTY_VIEW
      }
      const key = senderKey(sender)
      const saved = agentMessageSavedKind(sender)
      const facts = indexed.get(key)
      const tab = facts?.tab
      const status =
        tab?.type === 'terminal'
          ? tab.agentStatus
          : tab?.type === 'agent-session'
            ? tab.chatStatus
            : undefined
      const activity =
        tab?.type === 'terminal'
          ? sessionWorkerAddressedActivity(tab.agentStatus?.orchestration)
          : tab?.type === 'agent-session'
            ? tab.chatStatus
            : undefined
      const next = facts
        ? agentMessageSenderView(
            senderSession(sender) &&
              status &&
              !(tab?.type === 'terminal' && tab.agentStatus?.restoredUnconfirmed)
              ? {
                  agentType: facts.agentType,
                  dot: agentDotState(status, now),
                  ...(activity?.workerDispatchId && {
                    workerDispatchId: activity.workerDispatchId
                  }),
                  ...(activity?.workerPendingQuestion && { workerPendingQuestion: true as const })
                }
              : undefined,
            saved ?? facts.agentType
          )
        : saved
          ? { agentType: saved }
          : EMPTY_VIEW
      const previous = views.get(sender)
      if (
        previous &&
        previous.agentType === next.agentType &&
        previous.dot === next.dot &&
        previous.progress === next.progress &&
        previous.workerDispatchId === next.workerDispatchId &&
        previous.workerPendingQuestion === next.workerPendingQuestion
      ) {
        return previous
      }
      views.set(sender, next)
      return next
    }
  }
}
export const MobileAgentMessageContext = createContext<ReturnType<
  typeof createMobileAgentMessageSource
> | null>(null)
export const MobileAgentMessageOpenContext = createContext<
  ((from: AgentMessageSource, sender: Sender) => void) | undefined
>(undefined)
const noopSubscribe = () => () => {}
export function useMobileAgentMessageName(sender: Sender | undefined): string | null {
  const source = useContext(MobileAgentMessageContext)
  const read = useCallback(
    () => (sender && source ? source.name(sender) : agentMessageShownName(sender)),
    [source, sender]
  )
  return useSyncExternalStore(source?.subscribe ?? noopSubscribe, read, read)
}
export function useMobileAgentMessageView(sender: Sender | undefined): AgentMessageSenderView {
  const source = useContext(MobileAgentMessageContext)
  const read = useMemo(() => {
    const saved = agentMessageSavedKind(sender)
    const fallback = saved ? { agentType: saved } : EMPTY_VIEW
    return () => source?.view(sender) ?? fallback
  }, [source, sender])
  return useSyncExternalStore(source?.subscribe ?? noopSubscribe, read, read)
}
