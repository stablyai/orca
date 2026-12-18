import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import { useMobileAgentMessageReadableName } from './mobile-agent-message-readable-name'
import { parseTopoSessionAddress } from '../../../../../../src/shared/agent-session/identity/topo-session-address'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  agentMessageSavedKind,
  agentMessageSavedName,
  agentMessageSenderView,
  agentMessageShownName,
  resolveAgentMessageSenderName,
  type AgentMessageSenderView
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  agentMessageActivitySender,
  agentSenderIdentities,
  isKnownDifferentAgentKind
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-resolution'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import { agentDotState } from '../../../../worktree/agent-lineage/agent-row-display'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  senderActivityBadge,
  workerDockActivityBadge
} from '../../../../../../src/shared/orchestration/workers/worker-activity-badge'
import {
  createMobileAgentSenderStore,
  mobileAgentSenderStore,
  type MobileAgentSenderStore,
  type MobileIndexedTab,
  type MobileLiveTabScope,
  type MobileTerminalIdentity
} from './mobile-agent-sender-store'

type Sender = AgentMessageSource['senders'][number]
const EMPTY_VIEW: AgentMessageSenderView = Object.freeze({})
const EMPTY_DOCK: readonly WorkerDockEntry[] = []

function dockSenderKey(sender: Sender | undefined, dispatchId: string | undefined) {
  const address = sender?.party.address
  return dispatchId
    ? `dispatch:${dispatchId}`
    : address?.startsWith('dispatch:')
      ? address
      : undefined
}

type ResolvedTabMatch = {
  facts: MobileIndexedTab | undefined
  now: number
  isChat: boolean
  dispatchActor?: boolean
}

function legacyTabForSender(
  scope: MobileLiveTabScope | undefined,
  sender: Sender
): ResolvedTabMatch {
  const { address, topoSessionId, terminalHandle } = sender.party
  if (!scope || !address || address.startsWith('dispatch:')) {
    return { facts: undefined, now: 0, isChat: false }
  }
  const session = topoSessionId ?? parseTopoSessionAddress(address)
  if (session) {
    const facts = scope.legacy.get(`chat:${session}`)
    return { facts, now: scope.now, isChat: facts?.tab.type === 'agent-session' }
  }
  if (terminalHandle && !terminalHandle.startsWith('dispatch:')) {
    const facts = scope.legacy.get(`terminal:${terminalHandle}`)
    return { facts, now: scope.now, isChat: false }
  }
  return { facts: undefined, now: 0, isChat: false }
}

function tabStatusFor(tab: MobileSessionTab | undefined) {
  if (!tab) {
    return undefined
  }
  if (tab.type === 'terminal') {
    return tab.agentStatus?.restoredUnconfirmed ? undefined : tab.agentStatus
  }
  return tab.type === 'agent-session' ? tab.chatStatus : undefined
}

export function createMobileAgentMessageSource(
  hostKey?: string,
  worktreeId?: string,
  store?: MobileAgentSenderStore
) {
  const activeStore =
    store ?? (hostKey === undefined ? createMobileAgentSenderStore() : mobileAgentSenderStore)
  const host = hostKey ?? ''
  const worktree = worktreeId ?? ''
  const owner = Symbol('mobile-agent-message-source')
  const views = new WeakMap<Sender, Map<string, AgentMessageSenderView>>()
  let dock = new Map<string, WorkerDockEntry>()
  const dockListeners = new Map<string, Set<() => void>>()

  function resolveLiveMatch(sender: Sender, dispatchId: string | undefined): ResolvedTabMatch {
    const resolution = activeStore.resolve(host, sender, dispatchId)
    let match: ResolvedTabMatch
    if (resolution.kind === 'located') {
      const { location } = resolution
      const scope = activeStore.readLiveTabScope(location.host, location.worktreeId)
      const facts =
        scope?.byPaneKey.get(location.paneKey) ??
        (location.sessionId ? scope?.bySessionId.get(location.sessionId) : undefined)
      match = {
        facts,
        now: scope?.now ?? 0,
        isChat: Boolean(location.sessionId) || facts?.tab.type === 'agent-session',
        dispatchActor: location.dispatchActor
      }
    } else if (resolution.kind === 'legacy') {
      match = legacyTabForSender(activeStore.readLiveTabScope(host, worktree), sender)
    } else {
      return { facts: undefined, now: 0, isChat: false }
    }
    const saved = agentMessageSavedKind(sender)
    if (match.facts && !match.isChat && isKnownDifferentAgentKind(saved, match.facts.agentType)) {
      return { facts: undefined, now: 0, isChat: false }
    }
    return match
  }

  function cachedView(
    sender: Sender,
    dispatchId: string | undefined,
    next: AgentMessageSenderView
  ): AgentMessageSenderView {
    const key = dispatchId ?? ''
    let byDispatch = views.get(sender)
    const previous = byDispatch?.get(key)
    if (
      previous &&
      previous.agentType === next.agentType &&
      previous.dot === next.dot &&
      previous.progress === next.progress
    ) {
      return previous
    }
    if (!byDispatch) {
      byDispatch = new Map()
      views.set(sender, byDispatch)
    }
    byDispatch.set(key, next)
    return next
  }

  return {
    hostKey: host,
    locatedWorktree(sender: Sender, dispatchId?: string) {
      const resolution = activeStore.resolve(host, sender, dispatchId)
      if (resolution.kind === 'located') {
        const { host, sessionId, worktreeId } = resolution.location
        return { host, worktreeId: sessionId ? worktreeId : null }
      }
      return resolution.kind === 'legacy' &&
        worktree &&
        legacyTabForSender(activeStore.readLiveTabScope(host, worktree), sender).isChat
        ? { host, worktreeId: worktree }
        : null
    },
    updateDock(rows: readonly WorkerDockEntry[] = EMPTY_DOCK) {
      const previous = dock
      dock = new Map()
      for (const row of rows) {
        if (row.kind !== 'worker') {
          continue
        }
        dock.set(`dispatch:${row.dispatchId}`, row)
      }
      for (const key of new Set([...previous.keys(), ...dock.keys()])) {
        if (previous.get(key)?.state === dock.get(key)?.state) {
          continue
        }
        for (const notify of dockListeners.get(key) ?? []) {
          notify()
        }
      }
    },
    subscribeDock(key: string, notify: () => void) {
      const listeners = dockListeners.get(key) ?? new Set()
      listeners.add(notify)
      dockListeners.set(key, listeners)
      return () => {
        listeners.delete(notify)
        if (listeners.size === 0) {
          dockListeners.delete(key)
        }
      }
    },
    dockBadge(key: string | undefined) {
      const row = key ? dock.get(key) : undefined
      return row ? workerDockActivityBadge(row) : undefined
    },
    update(
      nextTabs: readonly MobileSessionTab[],
      nextTerminals: readonly MobileTerminalIdentity[],
      nextNow: number
    ) {
      activeStore.updateLiveTabs(host, worktree, owner, nextTabs, nextTerminals, nextNow)
    },
    dispose() {
      activeStore.removeLiveTabs(host, worktree, owner)
    },
    subscribeFor(sender: Sender | undefined, dispatchId: string | undefined, notify: () => void) {
      const identities = sender ? agentSenderIdentities(sender, dispatchId) : []
      return activeStore.subscribeSender(host, worktree, identities, notify)
    },
    name(sender: Sender, dispatchId?: string): string | null {
      const { facts, isChat } = resolveLiveMatch(sender, dispatchId)
      const tab = facts?.tab
      return resolveAgentMessageSenderName({
        localChat: isChat,
        botName: sender.bot ? agentMessageSavedName(sender) : null,
        customLabel: tab?.title,
        snapshotName: sender.name,
        tabLabel: tab?.title,
        address: sender.party.address
      })
    },
    view(sender: Sender | undefined, dispatchId?: string): AgentMessageSenderView {
      if (!sender) {
        return EMPTY_VIEW
      }
      const saved = agentMessageSavedKind(sender)
      const activity = agentMessageActivitySender(sender, dispatchId)
      const activeMatch = activity ? resolveLiveMatch(activity, undefined) : undefined
      const liveMatch = activeMatch?.facts ? activeMatch : resolveLiveMatch(sender, dispatchId)
      const status =
        activeMatch?.facts || liveMatch.dispatchActor
          ? tabStatusFor(liveMatch.facts?.tab)
          : undefined
      const liveAgentType = liveMatch.facts?.agentType
      const next = liveMatch.facts
        ? agentMessageSenderView(
            status
              ? { agentType: liveAgentType, dot: agentDotState(status, liveMatch.now) }
              : undefined,
            saved ?? liveAgentType
          )
        : saved
          ? { agentType: saved }
          : EMPTY_VIEW
      return cachedView(sender, dispatchId, next)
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

export function useMobileAgentMessageBadge(
  sender: Sender | undefined,
  dot: AgentMessageSenderView['dot'],
  { agentStartDispatchId }: Pick<NativeChatMessage, 'agentStartDispatchId'>
) {
  const source = useContext(MobileAgentMessageContext)
  const dispatchId = sender ? agentStartDispatchId : undefined
  const key = dockSenderKey(sender, dispatchId)
  const subscribe = useCallback(
    (notify: () => void) => (source && key ? source.subscribeDock(key, notify) : noopSubscribe()),
    [source, key]
  )
  const read = useCallback(() => source?.dockBadge(key), [source, key])
  const badge = useSyncExternalStore(subscribe, read, read)
  if (badge !== undefined) {
    return badge
  }
  return sender?.relation === 'worker' || key ? senderActivityBadge(dot) : undefined
}

export function useMobileAgentMessageName(
  sender: Sender | undefined,
  dispatchId?: string
): string | null {
  const source = useContext(MobileAgentMessageContext)
  const subscribe = useCallback(
    (notify: () => void) =>
      source ? source.subscribeFor(sender, dispatchId, notify) : noopSubscribe(),
    [source, sender, dispatchId]
  )
  const read = useCallback(
    () => (sender && source ? source.name(sender, dispatchId) : agentMessageShownName(sender)),
    [source, sender, dispatchId]
  )
  const { agentType } = useMobileAgentMessageView(sender, dispatchId)
  return useMobileAgentMessageReadableName(useSyncExternalStore(subscribe, read, read), agentType)
}

export function useMobileAgentMessageView(
  sender: Sender | undefined,
  dispatchId?: string
): AgentMessageSenderView {
  const source = useContext(MobileAgentMessageContext)
  const subscribe = useCallback(
    (notify: () => void) =>
      source ? source.subscribeFor(sender, dispatchId, notify) : noopSubscribe(),
    [source, sender, dispatchId]
  )
  const read = useMemo(() => {
    const saved = agentMessageSavedKind(sender)
    const fallback = saved ? { agentType: saved } : EMPTY_VIEW
    return () => source?.view(sender, dispatchId) ?? fallback
  }, [source, sender, dispatchId])
  return useSyncExternalStore(subscribe, read, read)
}
