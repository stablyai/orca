// An item's Activity lines for its linked automations, through the desktop's shared copy: "<agent> set
// wait <name>", and how each ended with the chat its run woke. The event's own word ("CI finished")
// reads in English, as the phone's run rows do.
import { createContext, useContext } from 'react'
import { Text } from 'react-native'
import { automationWaitLabel } from '../../../../src/shared/automations/automation-wait-label'
import { sayAutomationRunEnglish } from '../../../../src/shared/automations/automation-run-row-copy'
import {
  itemWaitEndedText,
  itemWaitSetText
} from '../../../../src/shared/automations/item-wait-copy'
import {
  itemWaitEnded,
  type ItemWaitFacts
} from '../../../../src/shared/automations/item-wait-events'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { typography } from '../../theme/mobile-theme'

/** Opens one of the item's agent chats by id; absent where the page can't open one. */
export const ItemWaitChatOpener = createContext<((chatId: string) => void) | null>(null)

export function MobileItemWaitSetLine({
  by,
  automations
}: {
  by: string
  automations: readonly ItemWaitFacts[]
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const label = automations.map((facts) => automationWaitLabel(facts, t, 'activity')).join(', ')
  return (
    <Text style={styles.line}>
      <Text style={styles.actor}>{by}</Text> {itemWaitSetText(label, t)}
    </Text>
  )
}

export function MobileItemWaitEndedLine({ data }: { data: Record<string, unknown> }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const openChat = useContext(ItemWaitChatOpener)
  const ended = itemWaitEnded(data)
  if (!ended) {
    return null
  }
  const { chatId } = ended
  const label = automationWaitLabel(ended, t, 'activity')
  return (
    <Text style={styles.line}>
      {itemWaitEndedText(ended, label, t, sayAutomationRunEnglish)}
      {chatId && openChat ? (
        <>
          {' · '}
          <Text style={styles.link} accessibilityRole="link" onPress={() => openChat(chatId)}>
            {t('bots.items.activity.openChat', 'Open chat')}
          </Text>
        </>
      ) : null}
    </Text>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: { fontSize: typography.bodySize, lineHeight: 20, color: colors.textMuted },
  actor: { fontWeight: '500', color: colors.textSecondary },
  link: { textDecorationLine: 'underline' }
}))
