import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_NOTICE_COPY } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { NativeChatDividerRow } from '../../NativeChatDividerRow'
import { NativeChatInterruptedContinueButton } from '../../usage/NativeChatInterruptedContinue'
import { useNativeChatOrcaStopView } from './native-chat-orca-stop-context'
import { NativeChatNoticeCard } from './NativeChatNoticeCard'

/** The rule after the history a moved chat brought along, and Continue when its reply waits. */
export function NativeChatMovedFromRow({ computer }: { computer: string }): React.JSX.Element {
  const t = useTranslate()
  const { offeredAfterMove, offeredTurnItemId, continueNow } = useNativeChatOrcaStopView()
  const label = t('components.native-chat.notices.movedFrom', NATIVE_CHAT_NOTICE_COPY.movedFrom)
  const divider = (
    <NativeChatDividerRow label={`${label} ${computer}`}>
      <span className="min-w-0 truncate">
        {label} <bdi>{computer}</bdi>
      </span>
    </NativeChatDividerRow>
  )
  return offeredAfterMove && offeredTurnItemId !== null ? (
    <div className="space-y-4">
      {divider}
      <NativeChatNoticeCard
        tone="notice"
        words={{
          title: t('components.native-chat.notices.stopTitleInterrupted', 'Response interrupted'),
          detail: t(
            'components.native-chat.notices.stopDetailMoved',
            'The chat moved during this response.'
          )
        }}
        action={<NativeChatInterruptedContinueButton size="toolbar" onContinue={continueNow} />}
      />
    </div>
  ) : (
    divider
  )
}
