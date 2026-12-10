import { useEffect, useRef } from 'react'
import type { Bot } from '../../../../../../../shared/bot-types'
import { botLaunchSeedOptions } from '../../../../../../../shared/bots/bot-launch'
import {
  readNativeChatComposerDraft,
  setNativeChatComposerTargetSelection
} from '../../../drafts/native-chat-composer-draft-store'
import { hydrateNativeChatComposerDrafts } from '../../../drafts/native-chat-composer-draft-load'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'
import type { NativeChatComposerTargetSelection } from '../../../drafts/native-chat-composer-draft-storage'

/** The pick a bot's Home Chat is owed once Settings moves the bot to another agent: only while the chat
 *  still runs the agent the Home was recorded for, so a switch the person made in the chat stays theirs. */
export function botHomeOwedPick(
  bot: Pick<Bot, 'agent' | 'chatAgent' | 'chatSessionId' | 'launch' | 'permissionMode'> | null,
  sessionId: string,
  activeAgent: string
): NativeChatComposerTargetSelection | null {
  if (
    !bot ||
    bot.chatSessionId !== sessionId ||
    bot.chatAgent !== activeAgent ||
    bot.agent === activeAgent
  ) {
    return null
  }
  const options = botLaunchSeedOptions(bot.launch)
  return {
    agent: bot.agent,
    ...(options ? { options } : {}),
    ...(bot.permissionMode ? { permissionMode: bot.permissionMode } : {}),
    pickedFromAgent: activeAgent
  }
}

/** Puts the owed pick where the composer's agent picker keeps its own, so the chip shows the new agent and
 *  every send carries it. A pick the person made is left alone; one this put there follows the bot. */
export function useBotHomeOwedPick(
  bot: Parameters<typeof botHomeOwedPick>[0],
  sessionId: string,
  activeAgent: string
): void {
  const owed = botHomeOwedPick(bot, sessionId, activeAgent)
  const owedKey = owed ? JSON.stringify(owed) : ''
  const lastOwedKey = useRef('')
  useEffect(() => {
    const withdrawn = lastOwedKey.current !== '' && owedKey === ''
    lastOwedKey.current = owedKey
    let cancelled = false
    // A pick is refused until the saved drafts load.
    void hydrateNativeChatComposerDrafts().then(() => {
      const scopeKey = structuredAgentSessionDraftScopeKey(sessionId)
      const current = readNativeChatComposerDraft(scopeKey).targetSelection
      // Only the bot's own earlier pick (one stamped against this agent) is replaced or dropped.
      const ours = current?.pickedFromAgent === activeAgent && current.agent !== activeAgent
      if (cancelled) {
        return
      }
      if (owed && (!current || ours)) {
        setNativeChatComposerTargetSelection(scopeKey, owed)
      } else if (withdrawn && ours) {
        setNativeChatComposerTargetSelection(scopeKey, undefined)
      }
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- owedKey stands for owed
  }, [owedKey, sessionId, activeAgent])
}
