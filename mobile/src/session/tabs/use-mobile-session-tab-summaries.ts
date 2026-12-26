import type { MobileSessionGroups } from '../mobile-session-groups'
import { createContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  buildMobileSessionTabSummary,
  mobileSessionTabStatus,
  type MobileSessionTabSummary
} from './mobile-session-tab-rows'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import type { Bot } from '../../../../src/shared/bot-types'
import { isOwnBotHome } from '../../../../src/shared/bots/chats/bot-home-of'
import { resolvePreWorkChatTabPresentation } from '../../../../src/shared/agent-session/conversation-naming/agent-session-chat-label'
import { mobileStructuredSessionStatusFeed } from '../native-chat/agent-session/mobile-structured-session-status-feed'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import { subscribeToNothing } from '../../../../src/shared/collections/subscribe-to-nothing'

const fork = Symbol('fork')
const userName = Symbol('userName')
type HomeTabBot = Pick<
  Bot,
  'name' | 'avatar' | 'avatarColor' | 'avatarOutfit' | 'chatSessionId'
> & {
  id?: string
}

export type MobileSessionTabSummariesController = Pick<
  MobileSessionGroups,
  'connection' | 'tabState' | 'terminalState' | 'selection' | 'bulkClose'
>

/** Every tab as the top bar and the sidebar draw it; the open tab never reads unread. */
export function useMobileSessionTabSummaries(
  {
    connection,
    tabState,
    terminalState,
    selection,
    bulkClose
  }: Pick<
    MobileSessionGroups,
    'connection' | 'tabState' | 'terminalState' | 'selection' | 'bulkClose'
  >,
  /** The route's agent, whose own Home tab is titled Home (`isOwnBotHome`) and marked with its avatar. */
  homeBot: HomeTabBot | null,
  /** The caller's one minute clock, so each owner wakes once a minute. */
  now: number,
  preWorkAgent: string | null
): MobileSessionTabSummary[] {
  const t = useMobileTranslation()
  const { visibleTabs } = bulkClose
  const { terminals } = terminalState
  const { activeSessionTabId } = tabState
  const { activeSessionTab } = selection
  const { client } = connection
  const identitiesByHandle = useMemo(() => {
    const byHandle = new Map<string, string | undefined>()
    for (const terminal of terminals) {
      // Preserve the first match, including a terminal with no agent.
      if (!byHandle.has(terminal.handle)) {
        byHandle.set(terminal.handle, terminal.agentIdentity)
      }
    }
    return byHandle
  }, [terminals])
  const hasAgingStatus = useMemo(
    () =>
      visibleTabs.some((tab) => {
        const status = mobileSessionTabStatus(tab)
        return status && status.state !== 'done'
      }),
    [visibleTabs]
  )
  // A missing or finished status has no freshness deadline.
  const statusTime = hasAgingStatus ? now : 0
  const summaries = useMemo(
    () =>
      visibleTabs.map((tab) => {
        const built = buildMobileSessionTabSummary(tab, identitiesByHandle, statusTime, t)
        // A teammate's Home comes titled from the host's records; only the viewer's own is "Home".
        return homeBot && tab.type === 'agent-session' && isOwnBotHome(homeBot, tab.sessionId)
          ? {
              ...built,
              title: t('bots.tabs.homeTitle', 'Home'),
              botAvatar: mobileBotAvatarSource(homeBot)
            }
          : built
      }),
    [visibleTabs, identitiesByHandle, statusTime, homeBot, t]
  )
  const { baseSummaries, activeIndex } = useMemo(() => {
    let activeIndex = -1
    let read: MobileSessionTabSummary[] | undefined
    for (let i = 0; i < summaries.length; i++) {
      const summary = summaries[i]
      if (summary.tab.id !== activeSessionTabId) {
        continue
      }
      activeIndex = i
      // The tab on screen is being read. Switching between read tabs leaves the list untouched.
      if (summary.unread) {
        read ??= summaries.slice()
        read[i] = { ...summary, unread: false }
      }
    }
    return { baseSummaries: read ?? summaries, activeIndex }
  }, [summaries, activeSessionTabId])

  const sessionId =
    preWorkAgent && activeSessionTab?.type === 'agent-session' ? activeSessionTab.sessionId : null
  const feed = client && sessionId ? mobileStructuredSessionStatusFeed(client) : null
  const naming = useSyncExternalStore(feed?.subscribe ?? subscribeToNothing, () => {
    const note = sessionId ? feed?.getNamingSnapshot().get(sessionId) : undefined
    if (note?.forkedFrom) {
      return fork
    }
    if (note?.forkedFrom !== null) {
      return undefined
    }
    return note.conversationNameSource === 'user' ? userName : note.conversationName
  })
  const active = baseSummaries[activeIndex]
  const preview = useMemo(() => {
    const tab = active?.tab
    if (
      !preWorkAgent ||
      tab?.type !== 'agent-session' ||
      tab.sessionId !== sessionId ||
      tab.forked ||
      naming === fork
    ) {
      return null
    }
    return resolvePreWorkChatTabPresentation({
      baseAgent: tab.agent,
      preWorkStagedAgent: preWorkAgent,
      tabLabel: active.title,
      conversationName: typeof naming === 'string' ? naming : null,
      customLabel: naming === undefined ? active.title : null,
      userNamed: naming === userName,
      isBotChat: !!active.botAvatar
    })
  }, [active, sessionId, naming, preWorkAgent])
  const agentId = preview?.agent ?? active?.agentId
  const title = preview?.label ?? active?.title
  return useMemo(() => {
    if (!active || (agentId === active.agentId && title === active.title)) {
      return baseSummaries
    }
    const staged = baseSummaries.slice()
    staged[activeIndex] = { ...active, title, agentId }
    return staged
  }, [baseSummaries, activeIndex, active, agentId, title])
}

/**
 * Hands the top bar's tab summaries to the sidebar without re-rendering the session around them:
 * the bar builds them once per change or minute, and only the sidebar reads them back.
 */
export function useMobileSessionTabSummaryChannel() {
  const [channel] = useState(() => {
    let value: readonly MobileSessionTabSummary[] = []
    const listeners = createListenerSet()
    return {
      get: () => value,
      set: (next: readonly MobileSessionTabSummary[]) => {
        if (next !== value) {
          value = next
          listeners.notify()
        }
      },
      subscribe: listeners.subscribe
    }
  })
  return channel
}

export type MobileSessionTabSummaryChannel = ReturnType<typeof useMobileSessionTabSummaryChannel>

export const MobileSessionTabSummariesContext =
  createContext<MobileSessionTabSummaryChannel | null>(null)

export function usePublishTabSummaries(
  channel: MobileSessionTabSummaryChannel,
  tabs: readonly MobileSessionTabSummary[]
): void {
  useLayoutEffect(() => channel.set(tabs), [channel, tabs])
}

export function useTabSummaries(
  channel: MobileSessionTabSummaryChannel
): readonly MobileSessionTabSummary[] {
  return useSyncExternalStore(channel.subscribe, channel.get, channel.get)
}
