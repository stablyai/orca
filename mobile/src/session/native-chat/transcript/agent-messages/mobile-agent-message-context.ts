import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileAgentHostScope } from '../../../../agents/mobile-agent-host-context'
import { useMobileRegisteredAgentLabelsVersion } from '../../../../agents/use-mobile-tui-agent-label'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileAgentMessageReadableName } from './mobile-agent-message-readable-name'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import {
  agentMessageSavedKind,
  agentMessageSavedName,
  agentMessageSenderView,
  agentMessageShownName,
  resolveAgentMessageSenderName,
  type AgentMessageSenderView
} from '#shared/agent-session/view/messages/agent-message-presentation'
import {
  agentMessageActivitySender,
  agentSenderIdentities,
  isKnownDifferentAgentKind
} from '#shared/orchestration/mailbox/agent-sender-resolution'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import { agentDotState } from '../../../../worktree/agent-lineage/agent-row-display'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { unlistedWorkerActivityBadge } from '#shared/orchestration/workers/worker-activity-badge'
import {
  createMobileAgentMessageDock,
  DOCK_BY_PANE,
  dockSenderKey,
  mobileDockMailBadge
} from './mobile-agent-message-dock'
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
  const dock = createMobileAgentMessageDock()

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

  function dockRow(sender: Sender | undefined, dispatchId: string | undefined) {
    const key = dockSenderKey(sender, dispatchId)
    if (!sender || key !== DOCK_BY_PANE) {
      return key ? dock.row(key) : undefined
    }
    const resolution = activeStore.resolve(host, sender)
    const session = sender.party.orcaSessionId ?? parseOrcaSessionAddress(sender.party.address)
    if (resolution.kind === 'located') {
      const { location } = resolution
      // A terminal can outlive its worker, so it only counts while it still runs one.
      return location.host === host && (session || location.dispatchActor)
        ? dock.rowAtPane(location.paneKey)
        : undefined
    }
    return resolution.kind !== 'ambiguous' && session
      ? dock.rowAtPane(chatPaneKey(session))
      : undefined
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
    updateDock: dock.update,
    subscribeDock: dock.subscribe,
    dockBadge(sender: Sender | undefined, dispatchId: string | undefined) {
      const row = dockRow(sender, dispatchId)
      return row && mobileDockMailBadge(row)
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
  t: Translate,
  hostId?: string | null
): string | null {
  const name = sender && source ? source.name(sender, dispatchId) : agentMessageShownName(sender)
  const agentType =
    name && sender
      ? (source?.view(sender, dispatchId).agentType ?? agentMessageSavedKind(sender))
      : undefined
  return mobileAgentMessageReadableName(name, agentType, t, hostId)
}

export function useMobileAgentMessageBadge(
  sender: Sender | undefined,
  dot: AgentMessageSenderView['dot'],
  { agentStartDispatchId }: Pick<NativeChatMessage, 'agentStartDispatchId'>
) {
  const source = useContext(MobileAgentMessageContext)
  const dispatchId = sender ? agentStartDispatchId : undefined
  const key = dockSenderKey(sender, dispatchId)
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!source || !key) {
        return noopUnsubscribe
      }
      const stopDock = source.subscribeDock(key, notify)
      // Where the sender runs can arrive after its dock row, even with no tab to redraw the row.
      const stopSender =
        key === DOCK_BY_PANE ? source.subscribeFor(sender, dispatchId, notify) : noopUnsubscribe
      return () => {
        stopDock()
        stopSender()
      }
    },
    [source, key, sender, dispatchId]
  )
  const read = useCallback(
    () => source?.dockBadge(sender, dispatchId),
    [source, sender, dispatchId]
  )
  const badge = useSyncExternalStore(subscribe, read, read)
  return badge !== undefined ? badge : key ? unlistedWorkerActivityBadge(dot) : undefined
}

export function useMobileAgentMessageName(sender: Sender | undefined, dispatchId?: string) {
  const hostScope = useMobileAgentHostScope()
  useMobileRegisteredAgentLabelsVersion(hostScope)
  const source = useContext(MobileAgentMessageContext)
  const t = useMobileTranslation()
  const subscribe = useCallback(
    (notify: () => void) =>
      source && sender ? source.subscribeFor(sender, dispatchId, notify) : noopUnsubscribe,
    [source, sender, dispatchId]
  )
  const read = useCallback(
    () => resolveMobileAgentMessageName(source, sender, dispatchId, t, hostScope),
    [source, sender, dispatchId, t, hostScope]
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
