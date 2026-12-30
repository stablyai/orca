import { Info } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_NOTICE_COPY } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { NativeChatDividerRow } from '../../NativeChatDividerRow'
import { NativeChatInterruptedContinueButton } from '../../usage/NativeChatInterruptedContinue'
import { useNativeChatOrcaStopView } from './native-chat-orca-stop-context'
import { sayNativeChatOrcaStopTranslated } from './native-chat-orca-stop-words-text'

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
      <div className="flex items-start gap-2 rounded-md border border-border bg-muted/20 p-3 text-sm text-chat-foreground-faint">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 flex-1 break-words">{sayNativeChatOrcaStopTranslated('move')}</p>
        <NativeChatInterruptedContinueButton onContinue={continueNow} />
      </div>
    </div>
  ) : (
    divider
  )
}
