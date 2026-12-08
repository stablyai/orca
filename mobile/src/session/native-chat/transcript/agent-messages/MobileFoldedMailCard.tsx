import { Fragment, memo, useContext, useMemo, useState } from 'react'
import { Bot, ChevronRight, Terminal } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type {
  AgentMessageSender,
  AgentMessageSource
} from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  agentMessageCanCopy,
  agentMessageSenderCanOpen
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  foldedMailSenderLabel,
  isSelfNamedScriptSender,
  type FoldedMailCardModel,
  type FoldedMailItem
} from '../../../../../../src/shared/agent-session/view/messages/folded-mail-card'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { MobileSourceCopyButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { cn, Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { StatusBadge } from '../../../../ui/components/Badge'
import { ICON_STROKE, Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { transcriptPressed } from '../messages/mobile-native-chat-message-styles'
import {
  MobileAgentMessageOpenContext,
  useMobileAgentMessageBadge,
  useMobileAgentMessageName,
  useMobileAgentMessageView
} from './mobile-agent-message-context'
import {
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from '../messages/MobileNativeChatEventRow'

const STACK_SIZE = 16
const STACK_STEP = 11
const STACK_GAP = 1.5
// A stacked sender glyph: an avatar stack below Paper's avatar sizes, as the row's 16 pt mark is.
const STACK_SLOT = 'absolute items-center justify-center overflow-hidden'

type MobileFoldedMailCardProps = {
  message: NativeChatMessage
  from: AgentMessageSource
  folded: FoldedMailCardModel
  lead: string
  unnamed: string
  fontScale: number
  onLongPress?: () => void
  status?: React.ReactNode
}

/** Folded orchestration mail burst on mobile: stacked distinct sender icons (max 5 + "+N"),
 *  sender names (or first subject + "and N more" for a single sender), and "N messages".
 *  Expanded, each message renders its own row with sender icon, type badge and subject. */
export const MobileFoldedMailCard = memo(function MobileFoldedMailCard({
  message,
  from,
  folded,
  lead: words,
  unnamed,
  fontScale,
  onLongPress,
  status
}: MobileFoldedMailCardProps) {
  const t = useMobileTranslation()
  const prose = useNativeChatProseText(fontScale)
  const waiting = message.queued === true
  const sender = folded.singleSender && !waiting ? folded.shownSenders[0] : undefined
  const dispatch = sender ? message.agentStartDispatchId : undefined
  const view = useMobileAgentMessageView(sender, dispatch)
  const badge = useMobileAgentMessageBadge(sender, view.dot, message)
  const text = useMemo(() => mobileNativeChatDisplayCopyText(message), [message])
  const canCopy = agentMessageCanCopy(text)
  const countLabel = t('chat.agentMessage.foldedCount', '{{count}} messages', {
    count: folded.messageCount
  })
  const singleSenderPreview =
    folded.singleSender && folded.firstSubject
      ? t('chat.agentMessage.foldedSinglePreview', '{{subject}}, and {{more}} more', {
          subject: folded.firstSubject,
          more: folded.moreMessageCount
        })
      : ''
  const spokenNames = folded.shownSenders
    .map((sender) => foldedMailSenderLabel(sender, sender.name, unnamed))
    .join(', ')
    .concat(folded.overflowSenderCount > 0 ? ` +${folded.overflowSenderCount}` : '')

  const row = (
    <MobileNativeChatEventRow
      testID={waiting ? 'agent-message-card-waiting' : 'agent-message-card'}
      wordsLines={2}
      wideIcon
      badge={badge}
      icon={
        <MobileFoldedMailIconStack
          senders={folded.shownSenders}
          overflow={folded.overflowSenderCount}
        />
      }
      label={`${words} ${spokenNames}${singleSenderPreview ? `: ${singleSenderPreview}` : ''}, ${countLabel}${
        waiting ? `, ${t('chat.agentMessage.row.notSentYet', 'not sent yet')}` : ''
      }`}
      timestamp={waiting ? null : message.timestamp}
      disclosureKey={`agent-message:${message.queuedMessageId ?? message.id}`}
      fontScale={fontScale}
      onLongPress={onLongPress}
      details={
        <View className="gap-1">
          {folded.items.map((item) => (
            <MobileFoldedMailItemRow
              key={item.messageId}
              from={from}
              item={item}
              unnamed={unnamed}
              prose={prose}
              onLongPress={onLongPress}
            />
          ))}
          {!folded.hasSubjects ? (
            <MobileNativeChatMarkdown
              content={text}
              rangeSelectable
              {...prose}
              onLongPress={onLongPress}
            />
          ) : null}
          {status}
          {canCopy ? (
            <View className="mt-0.5 self-start">
              <MobileSourceCopyButton
                text={text}
                accessibilityLabel={t('chat.message.copyMessage', 'Copy message')}
              />
            </View>
          ) : null}
        </View>
      }
    >
      {(open) => (
        <>
          {folded.shownSenders.map((sender, index) => (
            <Fragment key={sender.party.address}>
              {index > 0 ? ', ' : null}
              <MobileFoldedSenderName sender={sender} unnamed={unnamed} />
            </Fragment>
          ))}
          {folded.overflowSenderCount > 0 ? ` +${folded.overflowSenderCount}` : null}
          {singleSenderPreview && !open ? ` ${singleSenderPreview}` : null}
          {` · ${countLabel}`}
        </>
      )}
    </MobileNativeChatEventRow>
  )
  return waiting ? <View className="opacity-70">{row}</View> : row
})

function MobileFoldedMailIconStack({
  senders,
  overflow
}: {
  senders: readonly AgentMessageSender[]
  overflow: number
}) {
  const colors = useUiColors()
  const surface = colors.background
  const slotCount = senders.length + (overflow > 0 ? 1 : 0)
  const width = slotCount > 0 ? (slotCount - 1) * STACK_STEP + STACK_SIZE : STACK_SIZE
  return (
    <View style={{ width, height: STACK_SIZE }}>
      {senders.map((sender, index) => {
        const ring = index > 0 ? STACK_GAP : 0
        return (
          <View
            key={sender.party.address}
            className={STACK_SLOT}
            style={[
              {
                left: index * STACK_STEP - ring,
                top: -ring,
                width: STACK_SIZE + ring * 2,
                height: STACK_SIZE + ring * 2,
                borderWidth: ring,
                borderColor: surface,
                backgroundColor: surface,
                borderRadius: STACK_SIZE / 2 + ring
              }
            ]}
          >
            <MobileFoldedSenderGlyph sender={sender} size={16} />
          </View>
        )
      })}
      {overflow > 0 ? (
        <View
          className={cn(STACK_SLOT, 'bg-fill')}
          style={[
            {
              left: senders.length * STACK_STEP - STACK_GAP,
              top: -STACK_GAP,
              width: STACK_SIZE + STACK_GAP * 2,
              height: STACK_SIZE + STACK_GAP * 2,
              borderWidth: STACK_GAP,
              borderColor: surface,
              borderRadius: STACK_SIZE / 2 + STACK_GAP
            }
          ]}
        >
          <Text variant="caption" weight="medium" tone="muted" style={TABULAR}>
            +{overflow}
          </Text>
        </View>
      ) : null}
    </View>
  )
}

function MobileFoldedSenderGlyph({ sender, size }: { sender: AgentMessageSender; size: number }) {
  const colors = useUiColors()
  const view = useMobileAgentMessageView(sender)
  if (sender.bot) {
    return <Bot size={size} color={colors.foreground} strokeWidth={ICON_STROKE} />
  }
  if (view.agentType) {
    return <MobileAgentIcon agentId={view.agentType} size={size} />
  }
  if (isSelfNamedScriptSender(sender)) {
    return <Terminal size={size} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
  }
  return <Bot size={size} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
}

function MobileFoldedSenderName({
  sender,
  unnamed
}: {
  sender: AgentMessageSender
  unnamed: string
}) {
  const resolved = useMobileAgentMessageName(sender)
  return (
    <MobileNativeChatEventName>
      {foldedMailSenderLabel(sender, resolved, unnamed)}
    </MobileNativeChatEventName>
  )
}

function MobileFoldedMailItemRow({
  from,
  item,
  unnamed,
  prose,
  onLongPress
}: {
  from: AgentMessageSource
  item: FoldedMailItem
  unnamed: string
  prose: ReturnType<typeof useNativeChatProseText>
  onLongPress?: () => void
}) {
  const colors = useUiColors()
  const openSender = useContext(MobileAgentMessageOpenContext)
  const resolved = useMobileAgentMessageName(item.sender)
  const label = foldedMailSenderLabel(item.sender, resolved, unnamed)
  const [bodyOpen, setBodyOpen] = useState(false)
  const hasBody = item.body.length > 0
  const canOpen = Boolean(openSender && agentMessageSenderCanOpen(item.sender))

  const rowContent = (
    <View className="min-h-6 flex-row items-center gap-2">
      <View className="size-4 shrink-0 items-center justify-center">
        <MobileFoldedSenderGlyph sender={item.sender} size={16} />
      </View>
      {canOpen && !hasBody ? (
        <Pressable onPress={() => openSender?.(from, item.sender)}>
          <Text variant="caption" weight="semibold" className="shrink-0" numberOfLines={1}>
            {label}
          </Text>
        </Pressable>
      ) : (
        <Text variant="caption" weight="semibold" className="shrink-0" numberOfLines={1}>
          {label}
        </Text>
      )}
      {item.typeLabel ? <StatusBadge label={item.typeLabel} className="shrink-0" /> : null}
      {item.subject ? (
        <Text variant="caption" tone="muted" className="min-w-0 flex-1" numberOfLines={1}>
          {item.subject}
        </Text>
      ) : null}
      {hasBody ? (
        <View style={bodyOpen ? CHEVRON_OPEN : undefined}>
          <Icon icon={ChevronRight} size={16} color={colors.mutedForeground} />
        </View>
      ) : null}
    </View>
  )

  return (
    <View className="gap-0.5">
      {hasBody ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: bodyOpen }}
          onPress={() => setBodyOpen((current) => !current)}
          onLongPress={onLongPress}
          style={({ pressed }) => pressed && transcriptPressed}
        >
          {rowContent}
        </Pressable>
      ) : (
        rowContent
      )}
      {hasBody && bodyOpen ? (
        <View className="ml-5 pt-0.5">
          <MobileNativeChatMarkdown
            content={item.body}
            rangeSelectable
            {...prose}
            onLongPress={onLongPress}
          />
        </View>
      ) : null}
    </View>
  )
}

const CHEVRON_OPEN = { transform: [{ rotate: '90deg' }] } as const
const TABULAR = { fontVariant: ['tabular-nums'] } as const
