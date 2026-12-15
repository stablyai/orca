import { createContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  buildMobileSessionTabSummary,
  type MobileSessionTabSummary
} from './mobile-session-tab-rows'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import type { MobileSessionController } from '../use-mobile-session-controller'
import type { Bot } from '../../../../src/shared/bot-types'
import { isOwnBotHome } from '../../../../src/shared/bots/bot-home-of'
import { resolvePreWorkChatTabPresentation } from '../../../../src/shared/agent-session/conversation-naming/agent-session-chat-label'
import { mobileStructuredSessionStatusFeed } from '../native-chat/agent-session/mobile-structured-session-status-feed'

const noSubscription = () => () => {}

type HomeTabBot = Pick<
  Bot,
  'name' | 'avatar' | 'avatarColor' | 'avatarOutfit' | 'chatSessionId'
> & {
  id?: string
}

/** Every tab as the top bar and the sidebar draw it; the open tab never reads unread. */
export function useMobileSessionTabSummaries(
  controller: Pick<
    MobileSessionController,
    'visibleTabs' | 'terminals' | 'activeSessionTabId' | 'activeSessionTab' | 'client'
  >,
  /** The route's agent, whose own Home tab is titled Home (`isOwnBotHome`) and marked with its avatar. */
  homeBot: HomeTabBot | null,
  /** The caller's one minute clock, so each owner wakes once a minute. */
  now: number,
  preWorkAgent: string | null
): MobileSessionTabSummary[] {
  const t = useMobileTranslation()
  const { visibleTabs, terminals, activeSessionTabId, activeSessionTab, client } = controller
  const sessionId =
    preWorkAgent && activeSessionTab?.type === 'agent-session' ? activeSessionTab.sessionId : null
  const feed = client && sessionId ? mobileStructuredSessionStatusFeed(client) : null
  const naming = useSyncExternalStore(feed?.subscribe ?? noSubscription, () =>
    sessionId ? feed?.getNamingSnapshot().get(sessionId) : undefined
  )
  return useMemo(
    () =>
      visibleTabs.map((tab) => {
        const built = buildMobileSessionTabSummary(tab, terminals, now, t)
        // A teammate's Home comes titled from the host's records; only the viewer's own is "Home".
        const summary =
          homeBot && tab.type === 'agent-session' && isOwnBotHome(homeBot, tab.sessionId)
            ? {
                ...built,
                title: t('bots.tabs.homeTitle', 'Home'),
                botAvatar: mobileBotAvatarSource(homeBot)
              }
            : built
        if (
          tab.type === 'agent-session' &&
          tab.id === activeSessionTabId &&
          tab.sessionId === sessionId &&
          !tab.forked &&
          !naming?.forkedFrom
        ) {
          const { agent, label } = resolvePreWorkChatTabPresentation({
            baseAgent: tab.agent,
            preWorkStagedAgent: preWorkAgent,
            tabLabel: summary.title,
            conversationName: naming?.conversationName ?? null,
            // Only a current naming note confirms this title is a default.
            customLabel: naming?.forkedFrom === null ? null : summary.title,
            userNamed: naming?.conversationNameSource === 'user',
            isBotChat: !!summary.botAvatar
          })
          return { ...summary, title: label, agentId: agent ?? null, unread: false }
        }
        // The tab on screen is being read (useMarkViewedAgentRead), so it never rings.
        return summary.unread && tab.id === activeSessionTabId
          ? { ...summary, unread: false }
          : summary
      }),
    [visibleTabs, terminals, now, activeSessionTabId, homeBot, t, sessionId, naming, preWorkAgent]
  )
}

/**
 * Hands the top bar's tab summaries to the sidebar without re-rendering the session around them:
 * the bar builds them once per change or minute, and only the sidebar reads them back.
 */
export function useMobileSessionTabSummaryChannel() {
  const [channel] = useState(() => {
    let value: readonly MobileSessionTabSummary[] = []
    const listeners = new Set<() => void>()
    return {
      get: () => value,
      set: (next: readonly MobileSessionTabSummary[]) => {
        if (next !== value) {
          value = next
          listeners.forEach((notify) => notify())
        }
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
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
