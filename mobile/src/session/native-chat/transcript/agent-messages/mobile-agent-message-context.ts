import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileAgentMessageReadableName } from './mobile-agent-message-readable-name'
import { parseOrcaSessionAddress } from '../../../../../../src/shared/agent-session/identity/orca-session-address'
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
  if (dispatchId) {
    return `dispatch:${dispatchId}`
  }
  return sender?.party.address.startsWith('dispatch:') ? sender.party.address : undefined
}

type ResolvedTabMatch = {
  facts: MobileIndexedTab | undefined
  now: number
  isChat: boolean
  dispatchActor?: boolean
}
const EMPTY_MATCH: ResolvedTabMatch = { facts: undefined, now: 0, isChat: false }

function legacyTabForSender(
  scope: MobileLiveTabScope | undefined,
  sender: Sender
): ResolvedTabMatch {
  const { address, orcaSessionId, terminalHandle } = sender.party
  if (!scope || !address || address.startsWith('dispatch:')) {
    return EMPTY_MATCH
  }
  const session = orcaSessionId ?? parseOrcaSessionAddress(address)
  if (session) {
    const facts = scope.legacy.get(`chat:${session}`)
    return { facts, now: scope.now, isChat: facts?.tab.type === 'agent-session' }
  }
  if (terminalHandle && !terminalHandle.startsWith('dispatch:')) {
    return { facts: scope.legacy.get(`terminal:${terminalHandle}`), now: scope.now, isChat: false }
  }
  return EMPTY_MATCH
}

function tabStatusFor(tab: MobileSessionTab | undefined) {
  if (tab?.type === 'terminal') {
    return tab.agentStatus?.restoredUnconfirmed ? undefined : tab.agentStatus
  }
  return tab?.type === 'agent-session' ? tab.chatStatus : undefined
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
    let match: ResolvedTabMatch = EMPTY_MATCH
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
    }
    if (
      match.facts &&
      !match.isChat &&
      isKnownDifferentAgentKind(agentMessageSavedKind(sender), match.facts.agentType)
    ) {
      return EMPTY_MATCH
    }
    return match
  }

  function cachedView(
    sender: Sender,
    dispatchId: string | undefined,
    next: AgentMessageSenderView
  ) {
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
        if (row.kind === 'worker') {
          dock.set(`dispatch:${row.dispatchId}`, row)
        }
      }
      for (const key of new Set([...previous.keys(), ...dock.keys()])) {
        if (previous.get(key)?.state !== dock.get(key)?.state) {
          dockListeners.get(key)?.forEach((notify) => notify())
        }
      }
    },
    subscribeDock(key: string, notify: () => void) {
      const listeners = dockListeners.get(key) ?? new Set()
      listeners.add(notify)
      dockListeners.set(key, listeners)
      return () => {
        if (listeners.delete(notify) && listeners.size === 0) {
          dockListeners.delete(key)
        }
      }
    },
    dockBadge: (key: string | undefined) => {
      const row = key ? dock.get(key) : undefined
      return row ? workerDockActivityBadge(row) : undefined
    },
    update: (
      nextTabs: readonly MobileSessionTab[],
      nextTerminals: readonly MobileTerminalIdentity[],
      nextNow: number
    ) => activeStore.updateLiveTabs(host, worktree, owner, nextTabs, nextTerminals, nextNow),
    dispose: () => activeStore.removeLiveTabs(host, worktree, owner),
    subscribeIdentities(identities: readonly string[], notify: () => void) {
      return activeStore.subscribeSender(host, worktree, identities, notify)
    },
    subscribeFor(sender: Sender | undefined, dispatchId: string | undefined, notify: () => void) {
      const ids = sender ? agentSenderIdentities(sender, dispatchId) : []
      return activeStore.subscribeSender(host, worktree, ids, notify)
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

type MobileAgentMessageSource = ReturnType<typeof createMobileAgentMessageSource>

export const MobileAgentMessageContext = createContext<MobileAgentMessageSource | null>(null)
export const MobileAgentMessageOpenContext = createContext<
  ((from: AgentMessageSource, sender: Sender) => void) | undefined
>(undefined)
const noopUnsubscribe = () => {}

export function resolveMobileAgentMessageName(
  source: MobileAgentMessageSource | null,
  sender: Sender | undefined,
  dispatchId: string | undefined,
  t: Translate
): string | null {
  const name = sender && source ? source.name(sender, dispatchId) : agentMessageShownName(sender)
  const agentType =
    name && sender
      ? (source?.view(sender, dispatchId).agentType ?? agentMessageSavedKind(sender))
      : undefined
  return mobileAgentMessageReadableName(name, agentType, t)
}

export function useMobileAgentMessageBadge(
  sender: Sender | undefined,
  dot: AgentMessageSenderView['dot'],
  { agentStartDispatchId }: Pick<NativeChatMessage, 'agentStartDispatchId'>
) {
  const source = useContext(MobileAgentMessageContext)
  const key = dockSenderKey(sender, sender ? agentStartDispatchId : undefined)
  const subscribe = useCallback(
    (notify: () => void) => (source && key ? source.subscribeDock(key, notify) : noopUnsubscribe),
    [source, key]
  )
  const read = useCallback(() => source?.dockBadge(key), [source, key])
  const badge = useSyncExternalStore(subscribe, read, read)
  return badge !== undefined
    ? badge
    : sender?.relation === 'worker' || key
      ? senderActivityBadge(dot)
      : undefined
}

export function useMobileAgentMessageName(sender: Sender | undefined, dispatchId?: string) {
  const source = useContext(MobileAgentMessageContext)
  const t = useMobileTranslation()
  const subscribe = useCallback(
    (notify: () => void) =>
      source && sender ? source.subscribeFor(sender, dispatchId, notify) : noopUnsubscribe,
    [source, sender, dispatchId]
  )
  const read = useCallback(
    () => resolveMobileAgentMessageName(source, sender, dispatchId, t),
    [source, sender, dispatchId, t]
  )
  return useSyncExternalStore(subscribe, read, read)
}

export function useMobileAgentMessageView(sender: Sender | undefined, dispatchId?: string) {
  const source = useContext(MobileAgentMessageContext)
  const subscribe = useCallback(
    (notify: () => void) =>
      source && sender ? source.subscribeFor(sender, dispatchId, notify) : noopUnsubscribe,
    [source, sender, dispatchId]
  )
  const read = useMemo(() => {
    const saved = agentMessageSavedKind(sender)
    const fallback = saved ? { agentType: saved } : EMPTY_VIEW
    return () => source?.view(sender, dispatchId) ?? fallback
  }, [source, sender, dispatchId])
  return useSyncExternalStore(subscribe, read, read)
}
