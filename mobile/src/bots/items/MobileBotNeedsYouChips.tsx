// The chips under a Needs you row, from the title's start to the trailing edge.
import { View } from 'react-native'
import { FilterChip } from '../../components/nav-bar/FilterChip'
import { LIST_LEADING_INSET, LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { NeedsYouAnswer } from './needs-you-held-answers'

/** What a row's answers take: its title, for each chip's spoken label, and how an answer is held. */
export type RowAnswers = { title: string; disabled: boolean; answer: NeedsYouAnswer }

export type Choice = { label: string; quiet?: boolean; onPress: () => void }

export const sent = (t: Translate, label: string): string =>
  t('bots.needs.sent', 'Sent “{{answer}}”', { answer: label })

export const somethingWrong = (t: Translate): string =>
  t('common.loadError.generic', 'Something went wrong. Try again.')

/** Quiet ones (Other…, Deny, Decline) go last, as text alone. With `onOpen`, a quiet Other… after the
 *  choices, or Answer… alone, opens the ask. */
export function NeedsYouChips({
  choices,
  onOpen,
  title,
  disabled
}: Omit<RowAnswers, 'answer'> & { choices: readonly Choice[]; onOpen?: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const all = [...choices.filter((c) => !c.quiet), ...choices.filter((c) => c.quiet)]
  if (onOpen) {
    const label =
      choices.length > 0 ? t('chat.ask.other', 'Other…') : t('bots.needs.answer', 'Answer…')
    all.push({ label, quiet: true, onPress: onOpen })
  }
  return (
    <View style={styles.chips}>
      {all.map((choice) => (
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

const stylesSheet = themedStyleSheet(() => ({
  // Each pill's 44 pt touch box already spaces it from the row's last line.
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
