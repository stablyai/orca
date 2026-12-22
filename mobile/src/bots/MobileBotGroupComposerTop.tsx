import type { BotGroup } from '../../../src/shared/bots/bot-group'
import {
  pausedBotGroupQueues,
  resumeBotGroupQueues
} from '../../../src/shared/bots/bot-group-paused-queues'
import { MobileNativeChatInputLockStatus } from '../session/native-chat/composer/field/MobileNativeChatInputLockStatus'
import { MobileNativeChatQueuedMessages } from '../session/native-chat/input/queued-messages/MobileNativeChatQueuedMessages'
import { MobileNativeChatSendErrorBanner } from '../session/native-chat/status/MobileNativeChatSendErrorBanner'
import type { MobileNativeChatHostOutage } from '../session/native-chat/status/mobile-native-chat-host-outage'
import type { MobileBotGroupSession } from './MobileBotGroupTurns'

const NO_CARDS: never[] = []
const NO_MEMBERS: BotGroup['members'] = []

/** What stands on the room's composer: its outage, its last error, and the phone chat's Paused line for
 *  the whole room, whose waiting posts stay in the transcript. */
export function MobileBotGroupComposerTop({
  outage,
  error,
  onDismissError,
  group,
  sessions
}: {
  outage: MobileNativeChatHostOutage | null
  error: string | null
  onDismissError: () => void
  group: Pick<BotGroup, 'members'> | undefined
  sessions: ReadonlyMap<string, Pick<MobileBotGroupSession, 'queued'>>
}): React.JSX.Element {
  const paused = pausedBotGroupQueues(
    group?.members ?? NO_MEMBERS,
    ({ sessionId }) => sessions.get(sessionId)?.queued
  )
  return (
    <>
      <MobileNativeChatInputLockStatus
        lockReason="disconnected"
        waitingText=""
        hostOutage={outage}
      />
      <MobileNativeChatSendErrorBanner message={error} onDismiss={onDismissError} />
      {paused[0] ? (
        <MobileNativeChatQueuedMessages
          cards={NO_CARDS}
          pause={paused[0].pause}
          onResume={() => resumeBotGroupQueues(paused)}
        />
      ) : null}
    </>
  )
}
