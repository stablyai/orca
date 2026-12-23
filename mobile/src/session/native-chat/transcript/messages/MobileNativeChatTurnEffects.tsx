// "3 items added", beside a reply's Copy: what its turn changed, opening the list in a sheet.
import { useContext } from 'react'
import { Pressable, Text } from 'react-native'
import { ChevronRight, Clock } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBotCardOf } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import { BotItemOpenContext, useBotPanelOpener } from '../../../../bots/bot-item-open'
import type { BotPanelOpen } from '../../../../bots/MobileBotPanel'
import { automationWhenText } from '../../../../bots/mobile-bot-sheet-copy'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { MobileBotMemoryChanges } from '../bot-cards/MobileBotMemoryUpdatedRow'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetGroups,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import { botContextWords } from '../notices/native-chat-notice-line-text'
import { MobileNativeChatBotItemList } from './MobileNativeChatBotItemList'
import { chatMetaType, TRANSCRIPT_CHEVRON_SIZE } from './mobile-native-chat-message-styles'
import {
  botItemsCardOthers,
  botItemsCardRows,
  botItemsCardSummary
} from './mobile-native-chat-bot-items-card'

function effectWords(message: NativeChatMessage, t: Translate): string | null {
  if (message.botItemNote) {
    return botItemsCardSummary(botItemsCardOthers(botItemsCardRows(message.botItemNote, t)), t)
  }
  const saved = message.automationSaved
  if (saved) {
    return saved.change === 'updated'
      ? t('chat.turnEffects.automationUpdated', '{{name}} updated', { name: saved.automation.name })
      : t('chat.turnEffects.automationCreated', '{{name}} created', { name: saved.automation.name })
  }
  const notice = nativeChatNoticeBlock(message.blocks)
  if (notice?.botContext) {
    return botContextWords(notice.botContext.changed, t)
  }
  const card = notice ? nativeChatBotCardOf(notice) : null
  if (card?.kind !== 'memoryUpdated') {
    return null
  }
  const { added, removed, topics, otherChanges } = card.value
  return added.length > 0 && removed.length + topics.length + otherChanges === 0
    ? t('chat.turnEffects.remembered', '{{count}} things remembered', {
        count: added.length,
        defaultValue_one: '{{count}} thing remembered'
      })
    : t('components.native-chat.memoryUpdated.title', 'Memory updated')
}

/** The bot's page a change is on. */
function effectTarget(
  { automationSaved, blocks }: NativeChatMessage,
  automationIds: ReadonlySet<string>
): BotPanelOpen | null {
  if (automationSaved) {
    const { id } = automationSaved.automation
    return automationIds.has(id) ? { automation: id } : null
  }
  const changed = nativeChatNoticeBlock(blocks)?.botContext?.changed
  return changed ? { settings: changed.includes('soul') ? 'soul' : 'memory', only: true } : null
}

export function MobileNativeChatTurnEffects({
  effects,
  fontScale
}: {
  effects: readonly NativeChatMessage[]
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const sheet = useMobileNativeChatDetailsSheet()
  const openItem = useContext(BotItemOpenContext)
  const panel = useBotPanelOpener(useContext(MobileNativeChatBotIdentityContext)?.botId)
  const words = effects.map((effect) => effectWords(effect, t)).filter(Boolean)
  if (words.length === 0) {
    return null
  }
  const label = words.join(', ')
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={{ top: 14, bottom: 14 }}
        onPress={sheet.show}
        style={({ pressed }) => [styles.words, pressed && pressedStyle]}
        testID="turn-effects"
      >
        <Text numberOfLines={1} style={[styles.label, chatMetaType(fontScale)]}>
          {label}
        </Text>
        <ChevronRight size={TRANSCRIPT_CHEVRON_SIZE} strokeWidth={2} color={colors.textMuted} />
      </Pressable>
      <MobileNativeChatDetailsSheet
        sheet={sheet}
        title={words.length === 1 ? label : t('chat.turnEffects.title', 'What changed')}
      >
        {effects.map((effect) => {
          const saved = effect.automationSaved
          const notice = nativeChatNoticeBlock(effect.blocks)
          const card = notice ? nativeChatBotCardOf(notice) : null
          const target = panel && effectTarget(effect, panel.automationIds)
          return effect.botItemNote ? (
            <MobileNativeChatBotItemList
              key={effect.id}
              rows={botItemsCardOthers(botItemsCardRows(effect.botItemNote, t))}
              note={effect.botItemNote}
              open={openItem ? (uid) => sheet.close(() => openItem(uid)) : null}
            />
          ) : card?.kind === 'memoryUpdated' ? (
            <MobileBotMemoryChanges key={effect.id} note={card.value} close={sheet.close} />
          ) : (
            <MobileNativeChatSheetGroups key={effect.id}>
              <ListGroup>
                <ListRow
                  leading={
                    saved ? <Clock size={18} strokeWidth={2} color={colors.textMuted} /> : undefined
                  }
                  title={saved ? saved.automation.name : (effectWords(effect, t) ?? '')}
                  subtitle={
                    saved
                      ? automationWhenText(saved.automation, saved.automation.enabled, t)
                      : undefined
                  }
                  navigates={target !== null}
                  onPress={
                    panel && target ? () => sheet.close(() => panel.open(target)) : undefined
                  }
                />
              </ListGroup>
            </MobileNativeChatSheetGroups>
          )
        })}
      </MobileNativeChatDetailsSheet>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // The row's own end, away from Copy and ⋯.
  words: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    marginLeft: 'auto'
  },
  label: { flexShrink: 1, color: colors.textMuted }
}))
