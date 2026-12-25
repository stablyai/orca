import { useCallback, useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import type {
  BotGroupTranscript,
  BotGroupTranscriptAction
} from '../../../../shared/bots/bot-group-transcript'

export function useLocateBotGroupMessage({
  group,
  threadId,
  data,
  messages,
  apply
}: {
  group: BotGroup | undefined
  threadId: string | undefined
  data: BotGroupTranscript | null
  messages: readonly BotGroupMessage[]
  apply: (action: BotGroupTranscriptAction) => void
}) {
  const [locateTargetId, setLocateTargetId] = useState<string | null>(null)
  const clearLocateTarget = useCallback(() => setLocateTargetId(null), [])
  const locateOriginalMessage = useCallback(
    async (targetId: string): Promise<boolean> => {
      if (messages.some((m) => m.id === targetId)) {
        setLocateTargetId(targetId)
        return true
      }
      if (!group) {
        return false
      }
      let beforeSequence = data?.messages[0]?.sequence
      let hasMore = Boolean(data?.hasEarlier)
      while (hasMore && beforeSequence !== undefined) {
        const page = await callBotRpc<BotGroupTranscript>(group, 'bots.groups.read', {
          groupId: group.id,
          threadId,
          beforeSequence,
          includeReplies: true
        })
        apply({ kind: 'earlier', page: { ...page, beforeSequence } })
        if (page.messages.some((m) => m.id === targetId)) {
          setLocateTargetId(targetId)
          return true
        }
        const nextBefore = page.messages[0]?.sequence
        if (!page.hasEarlier || nextBefore === undefined || nextBefore >= beforeSequence) {
          break
        }
        beforeSequence = nextBefore
        hasMore = page.hasEarlier
      }
      return false
    },
    [messages, group, data, threadId, apply]
  )
  return { locateTargetId, clearLocateTarget, locateOriginalMessage }
}
