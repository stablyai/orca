// The chips under a Needs you row: its answers in a fill, the quiet last one (Other…, Deny, Decline) as
// text alone, from the title's start to the trailing edge.
import { View } from 'react-native'
import { FilterChip } from '../../components/nav-bar/FilterChip'
import { LIST_LEADING_INSET, LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { NeedsYouSend } from './needs-you-held-answers'

/** Holds one answer: what its toast says, and the send that goes once its Undo has passed. */
export type NeedsYouAnswer = (toast: string, send: NeedsYouSend) => void

export const sent = (t: Translate, label: string): string =>
  t('bots.needs.sent', 'Sent “{{answer}}”', { answer: label })

export type Choice = { label: string; quiet?: boolean; onPress: () => void }

export function NeedsYouChips({
  choices,
  title,
  disabled
}: {
  choices: readonly Choice[]
  /** The row's title, for each chip's spoken label. */
  title: string
  disabled: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.chips}>
      {choices.map((choice) => (
        <FilterChip
          key={choice.label}
          label={choice.label}
          variant={choice.quiet ? 'quiet' : 'answer'}
          disabled={disabled}
          accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
            action: choice.label,
            title
          })}
          onPress={choice.onPress}
        />
      ))}
    </View>
  )
}

export const somethingWrong = (t: Translate): string =>
  t('common.loadError.generic', 'Something went wrong. Try again.')

const stylesSheet = themedStyleSheet(() => ({
  // Under its row from the title's start to the trailing edge; each pill's 44 pt touch box already
  // spaces it from the row's last line, which keeps its own bottom padding.
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.sm,
    marginTop: -spacing.sm,
    paddingLeft: LIST_LEADING_INSET,
    paddingRight: LIST_ROW_PADDING,
    paddingBottom: spacing.xs
  }
}))
