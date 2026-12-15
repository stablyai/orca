import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import {
  briefNativeChatActivity,
  briefNativeChatRows
} from '../../../../shared/native-chat/transcript/row-content/native-chat-brief-activity'

export function useBotGroupActivity(
  scope: { messages: readonly NativeChatMessage[]; agentId: string | null },
  operationId: string,
  working: boolean,
  receipts: ReadonlyMap<string, unknown>
) {
  const t = useTranslate()
  const brief = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatAppearance?.briefActivity === true
  )
  const { messages, agentId } = scope
  const shown = useMemo(() => {
    if (!brief || !working || agentId !== null) {
      return null
    }
    return briefNativeChatRows(
      { messages, turnKeys: messages.map(() => operationId) },
      operationId,
      undefined,
      receipts
    )
  }, [brief, working, agentId, messages, operationId, receipts])
  const label = shown
    ? (shown.update ??
      briefNativeChatActivity(shown.activity, t) ??
      t('components.native-chat.status.working', 'Working…'))
    : undefined
  return { messages: shown?.messages ?? messages, label }
}
