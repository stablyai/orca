import { Pressable, Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import {
  BOT_MEMORY_UPDATED_COPY as COPY,
  botMemoryUpdatedRows,
  botMemoryUpdatedSummary,
  type BotMemoryUpdatedNote,
  type BotMemoryUpdatedRow
} from '../../../../../../src/shared/bots/bot-memory-updated-note'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { ICON_STROKE } from '../../../../ui/icon'
import { zoomedText } from '../messages/mobile-native-chat-message-styles'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { useBotPanelOpener } from '../../../../bots/bot-item-open'

function changeLabel(change: BotMemoryUpdatedRow['change'], t: Translate): string {
  switch (change) {
    case 'added':
      return t('chat.botCards.memory.added', COPY.added)
    case 'removed':
      return t('chat.botCards.memory.removed', COPY.removed)
    case 'noteChanged':
      return t('chat.botCards.memory.noteChanged', COPY.noteChanged)
  }
}

/** A quiet line that folds open to the bot's memory changes, and Open memory, as the desktop's. */
export function MobileBotMemoryUpdatedRow({
  note,
  cardId,
  fontScale
}: {
  note: BotMemoryUpdatedNote
  /** The transcript row carrying it, so its fold outlives the row. */
  cardId: string
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useMobileNativeChatDisclosure(`bot-memory:${cardId}`, false)
  const panel = useBotPanelOpener(note.botId)
  const Chevron = open ? ChevronDown : ChevronRight
  const meta = zoomedText('caption', fontScale)
  const body = zoomedText('subhead', fontScale)
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        hitSlop={8}
        className="flex-row items-center gap-1 self-start"
      >
        <Text variant="subhead" tone="muted" className="shrink" style={body}>
          {botMemoryUpdatedSummary(note)}
        </Text>
        <Chevron size={16} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
      </Pressable>
      {open ? (
        <View className="mt-1 gap-1 border-l-2 border-separator pl-3">
          {botMemoryUpdatedRows(note).map((row) => (
            <Text key={`${row.change}:${row.key}`} variant="subhead" style={body}>
              <Text variant="caption" tone="muted" style={meta}>
                {`${changeLabel(row.change, t)}  `}
              </Text>
              {row.change === 'noteChanged' ? (
                <Text variant="mono" style={zoomedText('mono', fontScale)}>
                  {row.text}
                </Text>
              ) : (
                <Span className={row.change === 'removed' ? 'line-through' : undefined}>
                  {row.text}
                </Span>
              )}
            </Text>
          ))}
          {note.otherChanges > 0 ? (
            <Text variant="subhead" style={body}>
              {t('chat.botCards.memory.indexChanged', COPY.indexChanged)}
            </Text>
          ) : null}
          {panel ? (
            <Pressable
              accessibilityRole="link"
              onPress={() => panel.open({ settings: 'memory' })}
              hitSlop={8}
              className="self-start"
            >
              <Text variant="caption" tone="muted" className="underline" style={meta}>
                {t('chat.botCards.memory.openMemory', COPY.openMemory)}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
