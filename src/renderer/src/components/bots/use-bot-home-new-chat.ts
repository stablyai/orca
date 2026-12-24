import { useMemo, useRef } from 'react'
import { translate } from '@/i18n/i18n'
import { openBotHomeTab, refreshBotHost } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { isOwnBotHome } from '../../../../shared/bots/bot-home-of'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatStructuredComposerTransport } from '../native-chat/composer/submit/native-chat-structured-composer-transport'
import { openBotChatTab } from './bot-session-open'
import { useBotChatIdentity } from './use-bot-chat-identity'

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
          try {
            const { sessionId: nextSessionId } = await callBotRpc<{ sessionId: string | null }>(
              bot,
              'bots.chat.reset',
              { botId: bot.id }
            )
            await refreshBotHost(bot.hostId)
            if (nextSessionId && !intent.moved()) {
              await (sharedBotHostOf(bot.hostId) !== null
                ? openBotHomeTab(bot, { current: () => !intent.moved() })
                : openBotChatTab(bot, nextSessionId, intent))
            }
          } catch (error) {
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
  }, [bot, isHome, onError])
}
