// Item changes in a bot chat: the desktop's quiet line (its words from the shared note lines), with the
// phone's wrap: several items list one chip per line, a long lead on its own line above them. Chips open
// the item where the screen can open one; the owner's comment is their own message under the item's chip.
import { useContext, useState } from 'react'
import { ListTodo, MessageSquare } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { isNativeChatOrcaCard } from '../../../../../../src/shared/native-chat/native-chat-orca-card'
import { stripSentImagePromptMarkers } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { isBotItemMail } from '../../../../../../src/shared/bots/bot-item-note-runs'
import { resolveBotItemOwnerName } from '../../../../../../src/shared/bots/bot-item-owner'
import type {
  BotItemNoteItem,
  BotItemNoteView
} from '../../../../../../src/shared/bots/bot-item-note'
import {
  botItemNoteLines,
  botItemNoteRunLine,
  type BotItemNoteLine,
  type BotItemNoteLineChat
} from '../../../../../../src/shared/bots/bot-item-note-lines'
import { botItemStatusName } from '../../../../../../src/shared/bots/bot-item-status-name'
import { BotChatOpenContext, BotItemOpenContext } from '../../../../bots/bot-item-open'
import { MobileBotItemCommentImages } from '../../../../bots/items/MobileBotItemCommentAttachments'
import { MobileBotItemStatusIcon } from '../../../../bots/items/MobileBotItemStatusIcon'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Pressable, Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { Prose } from '../message-content/MobileNativeChatProse'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import { useMobileNativeChatRowVisible } from '../viewport/mobile-native-chat-row-visibility'
import { MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP } from './mobile-native-chat-activity-join'
import { transcriptPressed, zoomedText } from './mobile-native-chat-message-styles'

/** Chips a bulk line shows before "+N more", as on the desktop. */
const CHIPS_SHOWN = 3
/** Longer leads ("You moved 3 items to Planned:") take their own line so the chips keep their width. */
const LEAD_BESIDE_CHIPS_MAX = 16
const CHIP_HEIGHT = 24
// With the lines' gap, the 12 pt a note row (4) and a message row (8) leave between them.
const BELOW_ANOTHER = { marginTop: 12 - MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP } as const
type Zoom = ReturnType<typeof zoomedText>

function ItemChip({
  item,
  fontScale,
  open
}: {
  item: BotItemNoteItem
  fontScale: number
  open: ((itemUid: string) => void) | null
}): React.JSX.Element {
  const t = useMobileTranslation()
  const body = (
    <>
      <MobileBotItemStatusIcon status={item.status} />
      <Text
        variant="caption"
        tone="muted"
        className="shrink"
        style={zoomedText('caption', fontScale)}
        numberOfLines={1}
      >
        {item.title}
      </Text>
    </>
  )
  const chip = { minHeight: CHIP_HEIGHT * fontScale }
  // The glyph alone shows the status, so the chip says it.
  const label = t('bots.items.chat.chipLabel', '{{title}}, {{status}}', {
    title: item.title,
    status: botItemStatusName(item.status, t)
  })
  return open ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t('bots.items.chat.opensInItems', 'Opens in Items')}
      onPress={() => open(item.uid)}
      className={CHIP}
      style={({ pressed }) => [chip, pressed && transcriptPressed]}
    >
      {body}
    </Pressable>
  ) : (
    <View accessible accessibilityLabel={label} className={CHIP} style={chip}>
      {body}
    </View>
  )
}

/** The chat that made a change, opening that chat where the screen can. */
function ChatChip({
  chat,
  fontScale
}: {
  chat: BotItemNoteLineChat
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const open = useContext(BotChatOpenContext)
  const body = (
    <>
      <MessageSquare
        size={16 * fontScale}
        strokeWidth={ICON_STROKE}
        color={colors.mutedForeground}
      />
      <Text
        variant="caption"
        tone="muted"
        className="shrink"
        style={zoomedText('caption', fontScale)}
        numberOfLines={1}
      >
        {chat.name}
      </Text>
    </>
  )
  const chip = { minHeight: CHIP_HEIGHT * fontScale }
  return open ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('bots.items.chat.openChat', 'Open {{chat}}', { chat: chat.name })}
      onPress={() => open(chat)}
      className={CHIP}
      style={({ pressed }) => [chip, pressed && transcriptPressed]}
    >
      {body}
    </Pressable>
  ) : (
    <View accessible accessibilityLabel={chat.name} className={CHIP} style={chip}>
      {body}
    </View>
  )
}

/** The words before the items' chips: the lead, the acting chat's chip with its words, and a linked worker. */
function Lead({
  line,
  type,
  fontScale
}: {
  line: BotItemNoteLine & { kind: 'line' }
  type: Zoom
  fontScale: number
}): React.JSX.Element {
  const { chat } = line
  const before = chat ? chat.after : line.lead
  const words = [before, line.link?.name, line.link?.after].filter(Boolean).join(' ')
  return (
    <>
      {chat && line.lead ? <LineText type={type}>{line.lead}</LineText> : null}
      {chat ? <ChatChip chat={chat} fontScale={fontScale} /> : null}
      {words ? <LineText type={type}>{words}</LineText> : null}
    </>
  )
}

function LineText({
  type,
  fixed = false,
  children
}: {
  type: Zoom
  fixed?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Text variant="footnote" tone="muted" className={fixed ? 'shrink-0' : 'shrink'} style={type}>
      {children}
    </Text>
  )
}

/** What follows the chips ("to In progress", "done: Merged", "Planned → In progress"). */
function lineEnd(line: BotItemNoteLine & { kind: 'line' }): string {
  return [line.tail, line.detail].filter(Boolean).join(': ')
}

function leadLength({ lead, chat, link }: BotItemNoteLine & { kind: 'line' }): number {
  return (
    lead.length +
    (chat ? chat.name.length + chat.after.length + 2 : 0) +
    (link ? link.name.length + link.after.length + 2 : 0)
  )
}

function QuietLine({
  line,
  fontScale,
  ownerName
}: {
  line: BotItemNoteLine & { kind: 'line' }
  fontScale: number
  ownerName?: string | null
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const open = useContext(BotItemOpenContext)
  const [allChips, setAllChips] = useState(false)
  const type = zoomedText('footnote', fontScale)
  // A chip's height: the glyph and a lead beside the chips centre on the first chip.
  const chipLine = { minHeight: CHIP_HEIGHT * fontScale }
  const chips = allChips ? line.items : line.items.slice(0, CHIPS_SHOWN)
  const hiddenChips = line.items.length - chips.length
  const end = lineEnd(line)
  const ownerBadge = ownerName ? <OwnerBadge name={ownerName} type={type} /> : null
  // A detail's colon stays on the chip's line when the rest wraps.
  const glued = !line.tail && line.detail ? ':' : null
  const icon = (
    <View className="justify-center" style={{ height: CHIP_HEIGHT * fontScale }}>
      <ListTodo size={16 * fontScale} strokeWidth={ICON_STROKE} color={colors.mutedForeground} />
    </View>
  )
  if (line.items.length === 1) {
    return (
      <View className="flex-row items-start gap-2">
        {icon}
        <View className={FLOW}>
          <Lead line={line} type={type} fontScale={fontScale} />
          <View className="max-w-full shrink flex-row items-center">
            <ItemChip item={line.items[0]!} fontScale={fontScale} open={open} />
            {glued ? (
              <LineText type={type} fixed>
                {glued}
              </LineText>
            ) : null}
          </View>
          {end ? <LineText type={type}>{end}</LineText> : null}
          {ownerBadge}
        </View>
      </View>
    )
  }
  return (
    <View className="flex-row items-start gap-2">
      {icon}
      <View
        className={
          leadLength(line) > LEAD_BESIDE_CHIPS_MAX
            ? 'min-w-0 flex-1'
            : 'min-w-0 flex-1 flex-row items-start gap-1'
        }
      >
        {line.chat || line.link ? (
          <View className={FLOW}>
            <Lead line={line} type={type} fontScale={fontScale} />
          </View>
        ) : line.lead ? (
          <View className="justify-center" style={chipLine}>
            <LineText type={type} fixed>
              {line.lead}
            </LineText>
          </View>
        ) : null}
        <View className="min-w-0 flex-1 items-start gap-1">
          {chips.map((item) => (
            <ItemChip key={item.uid} item={item} fontScale={fontScale} open={open} />
          ))}
          {hiddenChips > 0 ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => setAllChips(true)}
              style={({ pressed }) => pressed && transcriptPressed}
            >
              <Text variant="footnote" tone="muted" style={type}>
                {t('bots.items.chat.moreItems', '+{{count}} more', { count: hiddenChips })}
              </Text>
            </Pressable>
          ) : null}
          {end ? <LineText type={type}>{end}</LineText> : null}
          {ownerBadge}
        </View>
      </View>
    </View>
  )
}

function CommentLine({
  line,
  rowId,
  fontScale,
  belowAnother,
  ownerName
}: {
  line: BotItemNoteLine & { kind: 'comment' }
  rowId: string
  fontScale: number
  belowAnother: boolean
  ownerName?: string | null
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const open = useContext(BotItemOpenContext)
  const { imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const images = line.images?.length ? line.images : null
  const visible = useMobileNativeChatRowVisible(images ? rowId : null)
  // The comment's images go with its mail, so the [Image #N] its send wrote go, as on desktop.
  const text = stripSentImagePromptMarkers(line.text, line.images?.length ?? 0)
  return (
    // A message, so a row gap below what the note drew above it, not the lines' 3 pt.
    <View className="items-end gap-1" style={belowAnother ? BELOW_ANOTHER : undefined}>
      {images ? (
        <View className="w-[88%]">
          <MobileBotItemCommentImages
            images={images}
            source={imageSource ?? null}
            inChat
            visible={visible}
          />
        </View>
      ) : null}
      <View className="max-w-[88%] gap-1 rounded-lg border border-separator bg-fill px-3 py-2">
        <View className="flex-row flex-wrap items-center gap-2">
          <ListTodo
            size={16 * fontScale}
            strokeWidth={ICON_STROKE}
            color={colors.mutedForeground}
          />
          <Text variant="caption" tone="muted" style={zoomedText('caption', fontScale)}>
            {t('bots.items.chat.commentOn', 'On')}
          </Text>
          <ItemChip item={line.item} fontScale={fontScale} open={open} />
          {ownerName ? (
            <OwnerBadge
              name={ownerName}
              variant="caption"
              type={zoomedText('caption', fontScale)}
            />
          ) : null}
        </View>
        {text.trim() ? (
          <Prose block={{ type: 'text', text }} text={text} userMessage fontScale={fontScale} />
        ) : null}
      </View>
    </View>
  )
}

function OwnerBadge({
  name,
  variant = 'footnote',
  type
}: {
  name: string
  variant?: 'footnote' | 'caption'
  type: Zoom
}) {
  const t = useMobileTranslation()
  return (
    <Text variant={variant} tone="muted" className="shrink" style={type}>
      {`· ${t('bots.items.chat.forBotLead', 'For')} `}
      <Span className="font-medium text-foreground">{name}</Span>
    </Text>
  )
}

function noteLines(note: BotItemNoteView, t: Translate): BotItemNoteLine[] {
  return note.run ? [botItemNoteRunLine(note.run, t)] : botItemNoteLines(note, t)
}

export function MobileNativeChatBotItemNoteRow({
  note,
  rowId,
  fontScale
}: {
  note: BotItemNoteView
  rowId: string
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const lines = noteLines(note, t)
  const ownerName = resolveBotItemOwnerName(note.owner)
  const firstActivityIndex = lines.findIndex((line) => line.kind === 'line')
  return (
    <View className="px-4 py-1" style={ROW_GAP} testID={mobileNativeChatRowId(rowId)}>
      {lines.map((line, index) =>
        line.kind === 'comment' ? (
          <CommentLine
            key={`comment:${line.item.uid}`}
            line={line}
            rowId={rowId}
            fontScale={fontScale}
            belowAnother={index > 0}
            ownerName={firstActivityIndex === -1 && index === 0 ? ownerName : null}
          />
        ) : (
          <QuietLine
            key={`line:${line.items[0]!.uid}`}
            line={line}
            fontScale={fontScale}
            ownerName={index === firstActivityIndex ? ownerName : null}
          />
        )
      )}
    </View>
  )
}

/** A note's row; an empty one for item mail (its note shows the change) and a note folded into another,
 *  as on the desktop; null for any other message. */
export function mobileNativeChatBotItemRow(
  message: NativeChatMessage,
  rowId: string,
  fontScale: number
): React.JSX.Element | null {
  if (message.botItemNote) {
    return (
      <MobileNativeChatBotItemNoteRow
        note={message.botItemNote}
        rowId={rowId}
        fontScale={fontScale}
      />
    )
  }
  const folded =
    message.role === 'system' && message.blocks.length === 0 && !isNativeChatOrcaCard(message)
  return isBotItemMail(message) || folded ? <View testID={mobileNativeChatRowId(rowId)} /> : null
}

// One item: the lead, its chip and the rest flow as one sentence.
const FLOW = 'min-w-0 flex-1 flex-row flex-wrap items-center gap-x-1'
const ROW_GAP = { gap: MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP } as const
const CHIP = 'max-w-full shrink flex-row items-center gap-1 rounded-full bg-fill px-2'
