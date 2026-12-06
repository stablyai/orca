import { Fragment, useContext } from 'react'
import { ArrowUpRight } from 'lucide-react-native'
import {
  agentMessageSendersShown,
  type AgentMessageSource
} from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { agentMessageSenderCanOpen } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  botItemMailOwner,
  isBotItemMailSource,
  resolveBotItemOwnerName
} from '../../../../../../src/shared/bots/bot-item-owner'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { cn, Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { transcriptPressed } from '../messages/mobile-native-chat-message-styles'
import {
  MobileAgentMessageOpenContext,
  useMobileAgentMessageName
} from './mobile-agent-message-context'

// Queued names sit in a caption line, too short for a 44pt target.
const QUEUED_HIT_SLOP = { top: 8, bottom: 8 }
const SENDERS = 'flex-row flex-wrap gap-1'
const QUEUED_SENDERS = 'max-w-full flex-row flex-nowrap items-center gap-1'

/** A sender's name: the card's subhead semibold, or the queued line's caption. */
function Name({
  queued,
  emphasis = false,
  children
}: {
  queued: boolean
  emphasis?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return queued ? (
    <Text
      variant="caption"
      tone={emphasis ? 'foreground' : 'muted'}
      className="shrink"
      numberOfLines={1}
    >
      {children}
    </Text>
  ) : (
    <Text variant="subhead" weight="semibold" className="shrink">
      {children}
    </Text>
  )
}

function Meta({ fixed = false, children }: { fixed?: boolean; children: React.ReactNode }) {
  return (
    <Text variant="caption" tone="muted" className={fixed ? 'shrink-0' : 'shrink'}>
      {children}
    </Text>
  )
}

export function MobileAgentMessageSenders({
  from,
  queued = false,
  bare = false
}: {
  from: AgentMessageSource
  queued?: boolean
  /** Names only, without the queued line's "From": the row draws its own lead. */
  bare?: boolean
}) {
  const open = useContext(MobileAgentMessageOpenContext)
  const t = useMobileTranslation()
  if (isBotItemMailSource(from)) {
    const itemOwnerName = resolveBotItemOwnerName(botItemMailOwner(from))
    return (
      <View pointerEvents="box-none" className={queued ? QUEUED_SENDERS : SENDERS}>
        {itemOwnerName ? (
          <>
            <Meta fixed={queued}>{t('bots.items.chat.forBotLead', 'For')}</Meta>
            <Name queued={queued}>{itemOwnerName}</Name>
          </>
        ) : (
          <Name queued={queued}>{t('bots.items.chat.itemUpdate', 'Item update')}</Name>
        )}
      </View>
    )
  }
  const { shown, more } = agentMessageSendersShown(from)
  const occurrences = new Map<string, number>()
  const unnamed = t('session.agentMessageAttribution.unnamedSender', 'an agent')
  return (
    <View pointerEvents="box-none" className={queued ? QUEUED_SENDERS : SENDERS}>
      {queued && !bare ? (
        <Meta fixed>{t('session.agentMessageAttribution.fromSender', 'From')}</Meta>
      ) : null}
      {shown.length === 0 ? <Name queued={queued}>{unnamed}</Name> : null}
      {shown.map((sender, index) => {
        const identity = JSON.stringify(sender.party)
        const occurrence = occurrences.get(identity) ?? 0
        occurrences.set(identity, occurrence + 1)
        return (
          <Fragment key={`${identity}:${occurrence}`}>
            <SenderName sender={sender} from={from} open={open} queued={queued} unnamed={unnamed} />
            {/* Outside the name, so truncating a long name keeps "A…, B". */}
            {queued && index < shown.length - 1 ? (
              <Text variant="caption" tone="muted" className="-ml-1 shrink-0">
                ,
              </Text>
            ) : null}
          </Fragment>
        )
      })}
      {more > 0 ? <Meta>+{more}</Meta> : null}
    </View>
  )
}

function SenderName({
  sender,
  from,
  open,
  queued,
  unnamed
}: {
  queued: boolean
  unnamed: string
  sender: AgentMessageSource['senders'][number]
  from: AgentMessageSource
  open: React.ContextType<typeof MobileAgentMessageOpenContext>
}) {
  const colors = useUiColors()
  const name = useMobileAgentMessageName(sender) ?? unnamed
  const canOpen = open !== undefined && agentMessageSenderCanOpen(sender)
  return (
    <Pressable
      disabled={!canOpen}
      accessibilityRole={canOpen ? 'button' : undefined}
      onPress={() => open?.(from, sender)}
      pointerEvents={canOpen ? 'auto' : 'none'}
      hitSlop={queued ? QUEUED_HIT_SLOP : undefined}
      className={cn('flex-row items-center gap-1', queued && 'min-w-0 shrink')}
      style={({ pressed }) => pressed && transcriptPressed}
    >
      <Name queued={queued} emphasis={canOpen}>
        {name}
      </Name>
      {canOpen && !queued ? (
        <ArrowUpRight size={16} color={colors.foreground} strokeWidth={ICON_STROKE} />
      ) : null}
    </Pressable>
  )
}
