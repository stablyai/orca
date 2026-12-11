import type { NativeChatDeliveryNotice } from '../../messages/rows/NativeChatMessageRow'
import type { NativeChatMessageListHandle } from '../../messages/actions/use-native-chat-reveal-latest'

/** Stands in for the transcript: renders each message's delivery notice; a send in flight draws none. */
export function DeliveryNoticesMock({
  notices
}: {
  notices?: ReadonlyMap<string, NativeChatDeliveryNotice>
}): React.JSX.Element {
  return (
    <div data-testid="message-list">
      {[...(notices ?? [])].map(([id, notice]) => (
        <div key={id} data-message-id={id} data-sending={notice.sending ? true : undefined}>
          <span>{notice.text}</span>
        </div>
      ))}
    </div>
  )
}

export type StructuredSessionMessageListProps = {
  ref?: React.Ref<NativeChatMessageListHandle>
  isVisible?: boolean
  awaitingInput?: 'shown' | 'unshown' | null
  isWorking?: boolean
  stopping?: boolean
  runtimeContext?: unknown
  session?: { hasMore: boolean; loadingEarlier: boolean; loadEarlier: () => Promise<void> }
  deliveryNotices?: ReadonlyMap<string, NativeChatDeliveryNotice>
}
