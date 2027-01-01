import { useMemo } from 'react'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { NativeChatComposerNotice } from '../../native-chat/composer/controls/native-chat-composer-notice'
import type { BotGroupSession } from './BotGroupSessionReader'

/** The room's own notices, then each member's failed start as its own chat says it, under its name. */
export function useBotGroupStartFailureNotices(
  roomNotices: readonly NativeChatComposerNotice[],
  group: Pick<BotGroup, 'members'> | undefined,
  bots: readonly Pick<Bot, 'id' | 'name'>[],
  sessions: ReadonlyMap<string, Pick<BotGroupSession, 'startFailure'>>
): readonly NativeChatComposerNotice[] {
  return useMemo(() => {
    const failed = (group?.members ?? []).flatMap(({ botId, sessionId }) => {
      const notice = sessions.get(sessionId)?.startFailure
      if (!notice) {
        return []
      }
      const name = bots.find((bot) => bot.id === botId)?.name
      return [
        {
          ...notice,
          key: `${notice.key}:${botId}`,
          content: name ? (
            <>
              <span className="font-medium">{name}</span> · {notice.text}
            </>
          ) : undefined
        }
      ]
    })
    return failed.length > 0 ? [...roomNotices, ...failed] : roomNotices
  }, [roomNotices, group, bots, sessions])
}
