import { Text } from 'react-native'
import { Brain, PenLine, Plus, X } from 'lucide-react-native'
import {
  BOT_MEMORY_UPDATED_COPY as COPY,
  botMemoryUpdatedRows,
  botMemoryUpdatedSummary,
  type BotMemoryUpdatedNote,
  type BotMemoryUpdatedRow
} from '../../../../../../src/shared/bots/soul-memory/bot-memory-updated-note'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useBotPanelOpener } from '../../../../bots/items/bot-item-open'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetButton,
  MobileNativeChatSheetGroups,
  useMobileNativeChatDetailsSheet,
  type MobileNativeChatSheetClose
} from '../kit/MobileNativeChatDetailsSheet'
import { NOTIFICATION_MARK } from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'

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

/** What a memory update added, changed and removed, and the way to the memory itself. */
export function MobileBotMemoryChanges({
  note,
  close
}: {
  note: BotMemoryUpdatedNote
  close: MobileNativeChatSheetClose
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const panel = useBotPanelOpener(note.botId)
  const glyph = (change: BotMemoryUpdatedRow['change']) =>
    change === 'added' ? (
      <Plus size={16} strokeWidth={2.4} color={colors.statusGreen} />
    ) : change === 'removed' ? (
      <X size={16} strokeWidth={2.4} color={colors.statusRed} />
    ) : (
      <PenLine size={16} strokeWidth={2.2} color={colors.textSecondary} />
    )
  return (
    <MobileNativeChatSheetGroups>
      <ListGroup>
        {botMemoryUpdatedRows(note).map((row) => (
          <ListRow
            key={`${row.change}:${row.key}`}
            leading={glyph(row.change)}
            title={row.text}
            titleContent={
              <Text
                style={[
                  row.change === 'removed' && styles.removed,
                  row.change === 'noteChanged' && styles.mono
                ]}
              >
                {row.text}
              </Text>
            }
            wrapTitle
            accessible
            accessibilityLabel={`${changeLabel(row.change, t)}: ${row.text}`}
          />
        ))}
        {note.otherChanges > 0 ? (
          <ListRow
            key="index"
            leading={glyph('noteChanged')}
            title={t('chat.botCards.memory.indexChanged', COPY.indexChanged)}
            wrapTitle
          />
        ) : null}
      </ListGroup>
      {panel ? (
        <MobileNativeChatSheetButton
          label={t('chat.botCards.memory.openMemory', COPY.openMemory)}
          onPress={() => close(() => panel.open({ settings: 'memory' }))}
        />
      ) : null}
    </MobileNativeChatSheetGroups>
  )
}

/** The bot's memory changes as one line; tapping it opens what changed in a sheet. */
export function MobileBotMemoryUpdatedRow({
  note,
  cardId,
  fontScale
}: {
  note: BotMemoryUpdatedNote
  cardId: string
  fontScale: number
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const sheet = useMobileNativeChatDetailsSheet()
  return (
    <>
      <MobileNativeChatSettledLine
        icon={<Brain size={NOTIFICATION_MARK} strokeWidth={2} color={colors.textMuted} />}
        label={botMemoryUpdatedSummary(note, t)}
        onPress={sheet.show}
        fontScale={fontScale}
        testID={`bot-memory-updated:${cardId}`}
      />
      <MobileNativeChatDetailsSheet
        sheet={sheet}
        title={t('components.native-chat.memoryUpdated.title', 'Memory updated')}
      >
        <MobileBotMemoryChanges note={note} close={sheet.close} />
      </MobileNativeChatDetailsSheet>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  removed: { textDecorationLine: 'line-through', color: colors.textSecondary },
  mono: { fontFamily: typography.monoFamily, fontSize: type.chatMeta.fontSize }
}))
