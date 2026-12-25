import { useMemo, useRef } from 'react'
import { translate } from '@/i18n/i18n'
import { openBotHomeTab, refreshBotHost } from '@/lib/bot-catalog'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { watchChatOpenIntent, type ChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { isOwnBotHome } from '#shared/bots/bot-home-of'
import type { Bot } from '#shared/bot-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatStructuredComposerTransport } from '../native-chat/composer/submit/native-chat-structured-composer-transport'
import { openBotChatTab } from './bot-session-open'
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
    const opened = await openBotHomeTab(bot, {
      onQuietStop: () => {
        stoppedQuietly = true
      }
    })
    return opened || stoppedQuietly
  }
  const opened = await openBotChatTab(bot, nextSessionId, intent)
  return opened || intent.moved() || intent.linkOpened()
}

/** Client-side `/new-chat` handler for a bot's own Home Chat (equivalent to `orca bot new-chat`). */
export function useBotHomeNewChat(
  workspaceId: string | null,
  sessionId: string,
  target: RuntimeClientTarget,
  onError: (message: string | null) => void
): NativeChatStructuredComposerTransport['newChat'] {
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
          return translate('components.native-chat.newChat.pending', 'Starting a new Home Chat…')
        }
        pendingRef.current = true
        const intent = watchChatOpenIntent()
        void (async () => {
          let resetCommitted = false
          try {
            const { sessionId: nextSessionId } = await callBotRpc<{ sessionId: string | null }>(
              bot,
              'bots.chat.reset',
              { botId: bot.id }
            )
            resetCommitted = true
            await refreshBotHost(bot.hostId)
            if (nextSessionId && !(await focusReplacementHome(bot, nextSessionId, intent))) {
              onError(
                translate(
                  'components.native-chat.newChat.failed',
                  "Couldn't start a new Home Chat."
                )
              )
            }
          } catch (error) {
            if (!resetCommitted) {
              await refreshBotHost(bot.hostId).catch(() => undefined)
              const refreshed = readHostBots(bot.hostId).find((entry) => entry.id === bot.id)
              const committedNext =
                refreshed?.chatSessionId && refreshed.chatSessionId !== sessionId
                  ? refreshed.chatSessionId
                  : null
              if (committedNext && refreshed) {
                const opened = await focusReplacementHome(
                  { ...refreshed, hostId: bot.hostId },
                  committedNext,
                  intent
                ).catch((openError) => {
                  console.error(
                    '[bots] failed to open replacement Home Chat via /new-chat:',
                    openError
                  )
                  return false
                })
                if (opened) {
                  return
                }
              }
            }
            console.error('[bots] failed to start a new Home Chat via /new-chat:', error)
            onError(
              translate('components.native-chat.newChat.failed', "Couldn't start a new Home Chat.")
            )
          } finally {
            pendingRef.current = false
            intent.stop()
          }
        })()
        return null
      }
    }
  }, [bot, isHome, onError, sessionId])
}
