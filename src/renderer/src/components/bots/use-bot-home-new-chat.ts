import { useMemo, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab, readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { watchChatOpenIntent, type ChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { isOwnBotHome } from '#shared/bots/chats/bot-home-of'
import type { Bot } from '#shared/bot-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatStructuredComposerTransport } from '../native-chat/composer/submit/native-chat-structured-composer-transport'
import { openBotChatTab } from './chats/bot-session-open'
import { useBotChatIdentity } from './chats/use-bot-chat-identity'

async function focusReplacementHome(
  bot: Bot & { hostId: Parameters<typeof openBotHomeTab>[0]['hostId'] },
  nextSessionId: string,
  intent: ChatOpenIntent
): Promise<boolean> {
  if (intent.moved()) {
    return true
  }
  if (sharedBotHostOf(bot.hostId) !== null) {
    // openBotHomeTab installs its own watchChatOpenIntent; stop our pre-reset watcher first
    // so the opener's watcher does not retire and invalidate a caller currentness callback.
    intent.stop()
    let stoppedQuietly = false
    const opened = await openBotHomeTab(
      { ...bot, chatSessionId: nextSessionId },
      {
        onQuietStop: () => {
          stoppedQuietly = true
        }
      }
    )
    return opened || stoppedQuietly
  }
  // Stopping the final watcher also makes moved() true. Capture navigation before cleanup.
  let superseded = false
  const opened = await openBotChatTab(
    bot,
    nextSessionId,
    {
      ...intent,
      stop: () => {
        superseded = intent.moved()
        intent.stop()
      }
    },
    undefined,
    {
      onSuperseded: () => {
        superseded = true
      }
    }
  )
  return opened || superseded || intent.linkOpened()
}

async function resetHome(
  bot: NonNullable<ReturnType<typeof useBotChatIdentity>>,
  intent: ChatOpenIntent
): Promise<boolean> {
  let resetCommitted = false
  try {
    const { sessionId } = await callBotRpc<{ sessionId: string | null }>(bot, 'bots.chat.reset', {
      botId: bot.id
    })
    resetCommitted = true
    await refreshBotHost(bot.hostId)
    return !sessionId || (await focusReplacementHome(bot, sessionId, intent))
  } catch (error) {
    if (!resetCommitted) {
      // Handover can fail after the host has persisted the new Home. Reconcile the catalog
      // without claiming that a changed ID proves this particular reset succeeded.
      try {
        await refreshBotHost(bot.hostId)
        const current = readHostBots(bot.hostId).find((entry) => entry.id === bot.id)
        if (current?.chatSessionId && current.chatSessionId !== bot.chatSessionId) {
          await focusReplacementHome(bot, current.chatSessionId, intent)
        }
      } catch (recoveryError) {
        console.error('[bots] failed to reconcile the current Home Chat:', recoveryError)
      }
    }
    console.error('[bots] failed to start a new Home Chat via /new-chat:', error)
    return false
  } finally {
    intent.stop()
  }
}

/** Client-side `/new-chat` handler for a bot's own Home Chat (equivalent to `orca bot new-chat`). */
export function useBotHomeNewChat(
  workspaceId: string | null,
  sessionId: string,
  target: RuntimeClientTarget,
  onError: (message: string | null) => void
): NativeChatStructuredComposerTransport['newChat'] {
  const t = useTranslate()
  const bot = useBotChatIdentity(workspaceId, sessionId, target)
  const pendingRef = useRef(false)
  const isHome = isOwnBotHome(bot, sessionId)
  return useMemo(() => {
    if (!bot || !isHome) {
      return undefined
    }
    return {
      run: () => {
        if (pendingRef.current) {
          return t('components.native-chat.newChat.pending', 'Starting a new Home Chat…')
        }
        pendingRef.current = true
        void resetHome(bot, watchChatOpenIntent()).then((opened) => {
          pendingRef.current = false
          if (!opened) {
            onError(t('components.native-chat.newChat.failed', "Couldn't start a new Home Chat."))
          }
        })
        return null
      }
    }
  }, [bot, isHome, onError, t])
}
