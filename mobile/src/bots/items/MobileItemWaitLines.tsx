// An item's Activity lines for its linked automations, as the desktop words them: "<agent> set wait
// <name>", and how each ended. The phone reads the run wording in English, as its run rows do.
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

export function MobileItemWaitSetLine({
  by,
  automations
}: {
  by: string
  automations: readonly ItemWaitFacts[]
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const label = automations.map((facts) => automationWaitLabel(facts, t)).join(', ')
  return (
    <Text style={styles.line}>
      <Text style={styles.actor}>{by}</Text> {itemWaitSetText(label, t)}
    </Text>
  )
}

export function MobileItemWaitEndedLine({ data }: { data: Record<string, unknown> }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const ended = itemWaitEnded(data)
  return ended ? (
    <Text style={styles.line}>
      {itemWaitEndedText(ended, automationWaitLabel(ended, t), t, sayAutomationRunEnglish)}
    </Text>
  ) : null
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: { fontSize: typography.bodySize, lineHeight: 20, color: colors.textMuted },
  actor: { fontWeight: '500', color: colors.textSecondary }
}))
