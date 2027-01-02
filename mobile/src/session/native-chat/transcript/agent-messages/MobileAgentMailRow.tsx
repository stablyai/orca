import {
  useCallback,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { View } from 'react-native'
import type { AgentMessageSender } from '#shared/agent-session/journal/agent-session-message-source'
import { foldedMailSenderLabel } from '#shared/agent-session/view/messages/folded-mail-card'
import { agentSenderIdentities } from '#shared/orchestration/mailbox/agent-sender-resolution'
import { workerActivityBadgeLabel } from '#shared/orchestration/workers/worker-activity-badge'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileAgentHostScope } from '../../../../agents/mobile-agent-host-context'
import { useMobileRegisteredAgentLabelsVersion } from '../../../../agents/use-mobile-tui-agent-label'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatEventIcon } from '../messages/MobileNativeChatEventRow'
import { MobileNativeChatEventSheet } from '../messages/MobileNativeChatEventSheet'
import { useMobileNativeChatMessageTimeLabel } from '../messages/MobileNativeChatMessageTime'
import {
  MobileAgentMessageContext,
  resolveMobileAgentMessageName
} from './mobile-agent-message-context'
import type { MobileAgentMailBadge } from './mobile-agent-message-dock'

/** A logo, glyph or bot's face at the notification row's mark size, in the glyph slot. */
export const MAIL_TILE_LOGO = NOTIFICATION_MARK
export const MAIL_TILE_AVATAR = NOTIFICATION_MARK

/** Agent mail as a notification row: who, the first line and when; tapping opens the mail sheet. */
export function MobileAgentMailRow({
  leading,
  badge,
  countLabel,
  title,
  preview,
  timestamp,
  waiting,
  label,
  sheetTitle,
  sheetSubtitle,
  details,
  onLongPress,
  fontScale,
  testID
}: {
  leading: ReactNode
  /** The sender's live state on its logo. */
  badge?: MobileAgentMailBadge | null
  /** "12 messages", when the row stands for several. */
  countLabel?: string
  title: string
  preview?: string | null
  timestamp: number | null
  /** Not taken by the agent yet: dimmed, with "Not taken yet" where the time goes. */
  waiting: boolean
  /** The row's spoken words, before its state and time. */
  label: string
  sheetTitle: string
  sheetSubtitle?: string
  details: ((close: (after?: () => void) => void) => ReactNode) | null
  onLongPress?: () => void
  fontScale: number
  testID: string
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  // What runs once the sheet is gone, such as opening a worker's chat in its place.
  const afterClose = useRef<(() => void) | null>(null)
  const close = (after?: () => void) => {
    afterClose.current = after ?? null
    setOpen(false)
  }
  const time = useMobileNativeChatMessageTimeLabel(waiting ? null : timestamp, true)
  const state =
    badge === 'waiting'
      ? t('chat.agentMessage.row.workerWaiting', 'Waiting')
      : badge
        ? workerActivityBadgeLabel(badge, t)
        : null
  return (
    <View testID={testID}>
      <MobileNativeChatNotificationRow
        leading={<MobileNativeChatEventIcon badge={badge}>{leading}</MobileNativeChatEventIcon>}
        countLabel={countLabel}
        title={title}
        preview={preview}
        trailing={waiting ? t('chat.agentMessage.row.notTakenYet', 'Not taken yet') : null}
        dimmed={waiting}
        onPress={details ? () => setOpen(true) : undefined}
        onLongPress={details ? onLongPress : undefined}
        accessibilityLabel={[label, state, time?.full].filter(Boolean).join(', ')}
        fontScale={fontScale}
      />
      {details ? (
        <MobileNativeChatEventSheet
          visible={open}
          onClose={() => close()}
          onAfterClose={() => {
            const after = afterClose.current
            afterClose.current = null
            after?.()
          }}
          title={sheetTitle}
          subtitle={[sheetSubtitle, time?.short].filter(Boolean).join(' · ')}
        >
          {details(close)}
        </MobileNativeChatEventSheet>
      ) : null}
    </View>
  )
}

const noopUnsubscribe = () => {}

function collectSenderIdentities(
  senders: readonly AgentMessageSender[],
  dispatchId: string | undefined
): string[] {
  const identities: string[] = []
  for (const sender of senders) {
    for (const identity of agentSenderIdentities(sender, dispatchId)) {
      if (!identities.includes(identity)) {
        identities.push(identity)
      }
    }
  }
  return identities
}

/** Shown senders' names as a row names them, subscribed through one live listener. */
export function useMobileAgentMailSenderNames(
  senders: readonly AgentMessageSender[],
  unnamed: string,
  dispatchId?: string
): string[] {
  const hostScope = useMobileAgentHostScope()
  useMobileRegisteredAgentLabelsVersion(hostScope)
  const source = useContext(MobileAgentMessageContext)
  const t = useMobileTranslation()
  const identities = collectSenderIdentities(senders, dispatchId)
  const identitiesKey = identities.length === 0 ? '' : JSON.stringify(identities)
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!source || !identitiesKey) {
        return noopUnsubscribe
      }
      const parsed: string[] = JSON.parse(identitiesKey)
      return source.subscribeIdentities(parsed, notify)
    },
    [source, identitiesKey]
  )
  const cached = useRef<string[] | null>(null)
  const read = useCallback(() => {
    const next = senders.map((sender) =>
      foldedMailSenderLabel(
        sender,
        resolveMobileAgentMessageName(source, sender, dispatchId, t, hostScope),
        unnamed
      )
    )
    const previous = cached.current
    if (
      previous &&
      previous.length === next.length &&
      previous.every((value, index) => value === next[index])
    ) {
      return previous
    }
    cached.current = next
    return next
  }, [source, senders, unnamed, dispatchId, t, hostScope])
  return useSyncExternalStore(subscribe, read, read)
}

/** "Ava, Ben and 1 more". */
export function mobileAgentMailNames(names: readonly string[], more: number, t: Translate): string {
  const list = names.join(', ')
  return more > 0
    ? t('chat.agentMessage.row.namesAndMore', '{{names}} and {{count}} more', {
        names: list,
        count: more
      })
    : list
}
