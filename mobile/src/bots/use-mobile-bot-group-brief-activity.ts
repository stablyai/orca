import {
  briefNativeChatActivity,
  briefNativeChatRows
} from '../../../src/shared/native-chat/transcript/row-content/native-chat-brief-activity'
import { useNativeChatTextSettings } from '../session/native-chat/preferences/native-chat-text-settings'
import { foldMobileNativeChatMessages } from '../session/native-chat/transcript/projection/mobile-native-chat-render-data'
import { useMemo } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { BotGroupTurn } from '../../../src/shared/bots/bot-group'

export function useMobileBotGroupBriefActivity(
  source: Parameters<typeof foldMobileNativeChatMessages>[0],
  turn: BotGroupTurn,
  working: boolean
) {
  const t = useMobileTranslation()
  const { briefActivity } = useNativeChatTextSettings()
  const { messages, activity, update } = useMemo(() => {
    const folded = foldMobileNativeChatMessages(source, turn.agent)
    if (!briefActivity || !working) {
      return { messages: folded, activity: undefined, update: undefined }
    }
    return briefNativeChatRows(
      { messages: folded, turnKeys: folded.map(() => turn.operationId) },
      turn.operationId,
      undefined
    )
  }, [briefActivity, source, turn.agent, turn.operationId, working])
  const label =
    briefActivity && working
      ? (update ?? briefNativeChatActivity(activity, t) ?? t('chat.turnStatus.working', 'Working…'))
      : undefined
  return { messages, label }
}
