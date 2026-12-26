import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callBotRpc } from '@/lib/bot-hosts'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botErrorText } from '../core/bot-presentation'

/** Stops one member or every member in a shared bot group room, reporting refusals via toast. */
export function useBotGroupStop(
  group: Pick<BotGroup, 'id' | 'hostId'> | undefined,
  threadId: string | undefined
): { stop: (botId?: string) => void; stopAll: () => void } {
  const stop = useCallback(
    (botId?: string) => {
      if (!group) {
        return
      }
      void callBotRpc<{ results: { ok: boolean; refusal?: { message: string } }[] }>(
        group,
        'bots.groups.stop',
        { groupId: group.id, botId, threadId }
      )
        .then(({ results }) => {
          for (const result of results) {
            if (!result.ok) {
              toast.error(
                result.refusal?.message ??
                  translate('bots.groups.stopCouldNotBeConfirmed', 'Stop could not be confirmed.')
              )
            }
          }
        })
        .catch((error: unknown) => toast.error(botErrorText(error)))
    },
    [group, threadId]
  )
  const stopAll = useCallback(() => stop(), [stop])
  return { stop, stopAll }
}
