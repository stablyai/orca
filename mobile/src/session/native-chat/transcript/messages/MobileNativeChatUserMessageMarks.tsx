// The desktop's marks on a person's message: for one Orca delivered from Slack, GitHub, Linear or
// Discord, the "Sam Lee · Slack" tag and the folded lines from people without access; for one another
// person typed on their paired computer, "Sam Lee · Sam's MacBook Pro"; "Sent as goal".
import { MobileNativeChatMessageDelivery } from '../notices/MobileNativeChatDeliveryNotice'
import { createContext, useContext, useState } from 'react'
import type { StyleProp, TextStyle } from 'react-native'
import { ChevronRight, Goal } from 'lucide-react-native'
import type { ConnectorMessageAsker } from '../../../../../../src/shared/connector-message-asker'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  connectorAskerTagView,
  connectorNoAccessView
} from '../../../../../../src/shared/connectors/connector-message-asker-view'
import { MobileConnectorSourceIcon } from '../../../../bots/MobileConnectorSourceIcon'
import { resolveBotItemOwnerName } from '../../../../../../src/shared/bots/bot-item-owner'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { MobileNativeChatAutomationResultsCarried } from '../MobileNativeChatBotRowNotes'
import { cn, Pressable, Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Avatar } from '../../../../ui/components/Avatar'
import { Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { transcriptPressed } from './mobile-native-chat-message-styles'
import { MobileSlackMirrorPostLine } from '../../slack-mirror/MobileSlackMirrorPost'
import { useMobileSlackMirrorContext } from '../../slack-mirror/use-mobile-slack-mirror'
import { slackMirrorPostedAsker } from '../../../../../../src/shared/connectors/slack-mirror-state'
import {
  otherPersonTypistWords,
  typistOtherThanViewer,
  type PersonTypist
} from '../../../../../../src/shared/agent-session/journal/agent-journal-typed-by'

const ICON_SIZE = 16
/** A tag: a 24 pt pill with a hairline edge, caption words. */
const TAG = 'h-6 max-w-full flex-row items-center gap-1 rounded-full border border-separator px-2'

/** Whose this chat's view is: a shared agent's chat names the account it is shared with. Null for the
 *  phone's own computers (it has no Orca sign-in of its own), where the host's comparison decides. */
export const MobileChatViewerAccountContext = createContext<string | null>(null)

/** The typist when someone other than the viewer, by the one rule the desktop uses. */
export function usePhoneOtherPersonTypist(
  typist: PersonTypist | undefined
): PersonTypist | undefined {
  return typistOtherThanViewer(typist, useContext(MobileChatViewerAccountContext))
}

// The phone has no avatar cache, so a person shows by initials, as the desktop does when it can't load one.
// The 24 pt avatar fills the tag's height at its leading end.
function Initials({ name }: { name: string }): React.JSX.Element {
  return <Avatar size={24} name={name} className="-ml-2" />
}

export function MobileNativeChatConnectorAskerTag({
  asker,
  nameless = false
}: {
  asker: ConnectorMessageAsker
  /** Only the place: a sender tag beside it already names who typed it. */
  nameless?: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const view = connectorAskerTagView(asker, t)
  const { own, name, place, open } = view
  // Spoken like it reads: a nameless tag never credits the synthetic owner ("You in Slack").
  const label = nameless ? place : view.label
  const content = (
    <>
      {own || nameless ? null : <Initials name={name} />}
      {nameless ? null : (
        <>
          <Text variant="caption" weight="medium" tone="muted" className="shrink" numberOfLines={1}>
            {name}
          </Text>
          <Text variant="caption" tone="muted">
            ·
          </Text>
        </>
      )}
      <MobileConnectorSourceIcon source={asker.source} size={ICON_SIZE} />
      <Text variant="caption" tone="muted" className="shrink" numberOfLines={1}>
        {place}
      </Text>
    </>
  )
  if (!open) {
    return (
      <View className={TAG} accessible accessibilityLabel={label}>
        {content}
      </View>
    )
  }
  return (
    <Pressable
      className={TAG}
      style={({ pressed }) => pressed && transcriptPressed}
      accessibilityRole="link"
      accessibilityLabel={`${label}. ${open.label}`}
      hitSlop={{ top: 8, bottom: 8 }}
      onPress={() => openExternalLink(open.url)}
    >
      {content}
    </Pressable>
  )
}

/** "Sam Lee · Sam's MacBook Pro"; the phone has no tooltip, so it speaks the full line. */
function MobileNativeChatTypedByTag({ typist }: { typist: PersonTypist }): React.JSX.Element {
  const t = useMobileTranslation()
  const { name, computer, label } = otherPersonTypistWords(typist, t)
  return (
    <View className={cn(TAG, 'min-w-0 shrink')} accessible accessibilityLabel={label}>
      <Text variant="caption" weight="medium" tone="muted" className="shrink" numberOfLines={1}>
        {name}
      </Text>
      <Text variant="caption" tone="muted">
        ·
      </Text>
      <Text variant="caption" tone="muted" className="shrink" numberOfLines={1}>
        {computer}
      </Text>
    </View>
  )
}

/** A person's own Orca-typed message: who typed it when another person did, and once it is in the
 *  chat's Slack thread the "You · Slack" tag (just "Slack" beside another person's name). */
function MobileTypedMessageTags({
  message
}: {
  message: NativeChatMessage
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const mirror = useMobileSlackMirrorContext()
  const posted = mirror?.link.mirrorPosts?.[message.id]?.state === 'posted'
  const typist = usePhoneOtherPersonTypist(message.typist)
  const itemOwnerName = resolveBotItemOwnerName(message.itemOwner)
  if (!posted && !typist && !itemOwnerName) {
    return null
  }
  return (
    <View className="mb-1 items-end gap-1 self-stretch">
      <View className="max-w-full flex-row justify-end gap-1">
        {itemOwnerName ? (
          <View
            className={cn(TAG, 'min-w-0 shrink')}
            accessible
            accessibilityLabel={t('bots.items.chat.forBot', 'For {{name}}', {
              name: itemOwnerName
            })}
          >
            <Text variant="caption" tone="muted">
              {t('bots.items.chat.forBotLead', 'For')}
            </Text>
            <Text
              variant="caption"
              weight="medium"
              tone="muted"
              className="shrink"
              numberOfLines={1}
            >
              {itemOwnerName}
            </Text>
          </View>
        ) : null}
        {typist ? <MobileNativeChatTypedByTag typist={typist} /> : null}
        {posted && mirror ? (
          <MobileNativeChatConnectorAskerTag
            asker={slackMirrorPostedAsker(mirror.link)}
            nameless={typist !== undefined}
          />
        ) : null}
      </View>
    </View>
  )
}

/** The queued card's "From Sam Lee · Sam's MacBook Pro", where the owner's own card reads "You". */
export function MobileQueuedTypedByLine({
  typist,
  textStyle
}: {
  typist: PersonTypist
  textStyle: StyleProp<TextStyle>
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { name, computer, label } = otherPersonTypistWords(typist, t)
  // Takes only the room the row's "Queued" lead leaves; the computer gives way before the name.
  // `textStyle` is the queued card's own meta type.
  return (
    <View
      className="min-w-0 shrink grow basis-0 flex-row items-center gap-1"
      accessible
      accessibilityLabel={label}
    >
      <Span className="shrink-0" style={textStyle}>
        {t('session.agentMessageAttribution.fromSender', 'From')}
      </Span>
      <Span numberOfLines={1} className="shrink text-foreground" style={textStyle}>
        {name}
      </Span>
      <Span className="shrink-0" style={textStyle}>
        ·
      </Span>
      <Span numberOfLines={1} className="shrink grow basis-0" style={textStyle}>
        {computer}
      </Span>
    </View>
  )
}

/** The tag (not on another agent's card, which names its own sender) and any no-access lines. */
export function MobileNativeChatConnectorMarks({
  message,
  tagged,
  end
}: {
  message: NativeChatMessage
  tagged: boolean
  /** Aligned to the person's bubble. */
  end: boolean
}): React.JSX.Element | null {
  const { asker } = message
  if (!asker) {
    return tagged && end ? <MobileTypedMessageTags message={message} /> : null
  }
  return (
    <View className={end ? 'mb-1 items-end gap-1' : 'mb-1 items-start gap-1'}>
      {tagged ? <MobileNativeChatConnectorAskerTag asker={asker} /> : null}
      {asker.noAccess ? <MobileNativeChatConnectorNoAccessNote asker={asker} /> : null}
    </View>
  )
}

/** Under the person's bubble, as on desktop: its Slack post's line, "Sent as goal", then the
 *  automation results it carried. */
export function MobileNativeChatUserMessageNotes({
  message
}: {
  message: NativeChatMessage
}): React.JSX.Element {
  return (
    <>
      <MobileSlackMirrorPostLine messageId={message.id} />
      <MobileNativeChatMessageDelivery messageId={message.id} />
      {message.sentAs === 'goal' ? <MobileNativeChatSentAsGoal /> : null}
      {message.automationResultsCarried ? (
        <MobileNativeChatAutomationResultsCarried count={message.automationResultsCarried} />
      ) : null}
    </>
  )
}

export function MobileNativeChatSentAsGoal(): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  return (
    <View className="mt-1 flex-row items-center gap-1">
      <Icon icon={Goal} size={16} color={colors.mutedForeground} />
      <Text variant="caption" tone="muted">
        {t('components.native-chat.goal.sentAsGoal', 'Sent as goal')}
      </Text>
    </View>
  )
}

/** Collapsed under one note, each line muted and marked, so they read as context, never a request. */
export function MobileNativeChatConnectorNoAccessNote({
  asker
}: {
  asker: ConnectorMessageAsker
}): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const view = connectorNoAccessView(asker, t)
  if (!view) {
    return null
  }
  return (
    <View className="max-w-[88%] items-end gap-2">
      <Pressable
        className="flex-row items-center gap-1"
        style={({ pressed }) => pressed && transcriptPressed}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={{ top: 8, bottom: 8 }}
        onPress={() => setOpen(!open)}
      >
        <Text variant="caption" tone="muted">
          {view.toggle}
        </Text>
        <View style={open ? CHEVRON_OPEN : undefined}>
          <Icon icon={ChevronRight} size={16} color={colors.mutedForeground} />
        </View>
      </Pressable>
      {open
        ? view.lines.map((line) => (
            <View key={line.key} className="max-w-full items-end gap-0.5">
              <View className={cn(TAG, 'border-dashed')} accessible accessibilityLabel={line.title}>
                <Initials name={line.name} />
                <Text variant="caption" tone="muted" className="shrink" numberOfLines={1}>
                  {line.name}
                </Text>
                <Text variant="caption" tone="muted">
                  ·
                </Text>
                <MobileConnectorSourceIcon source={asker.source} size={ICON_SIZE} />
                <Text variant="caption" tone="muted">
                  {view.sourceName}
                </Text>
                <Text variant="caption" tone="muted">
                  ·
                </Text>
                <Text variant="caption" tone="muted">
                  {view.noAccessLabel}
                </Text>
              </View>
              <Text
                selectable
                variant="subhead"
                tone="muted"
                className="border-r-2 border-separator pr-2"
              >
                {line.text}
              </Text>
            </View>
          ))
        : null}
    </View>
  )
}

const CHEVRON_OPEN = { transform: [{ rotate: '90deg' }] } as const
