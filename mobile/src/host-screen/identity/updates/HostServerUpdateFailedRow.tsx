import { useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ListRow } from '../../../components/list/ListGroup'
import { MobileBotTextButton } from '../../../bots/MobileBotTextButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, spacing, type, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

/**
 * A server update that failed: the translated summary, with the computer's own (untranslated,
 * often technical) reason kept behind Details for anyone who needs it.
 */
export function HostServerUpdateFailedRow(props: {
  title: string
  leading: ReactNode
  /** What the computer or the connection said; empty when it said nothing. */
  reason: string
  online: boolean
  onTryAgain: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const [open, setOpen] = useState(false)
  const tryAgain = (
    <MobileBotTextButton
      accent
      label={t('host.updates.tryAgain', 'Try again')}
      disabled={!props.online}
      onPress={props.onTryAgain}
    />
  )
  // An open reason runs several lines: the icon and Try again stay with the title, not its middle.
  return (
    <ListRow
      title={props.title}
      leading={props.leading}
      leadingAlign={open ? 'firstLine' : 'center'}
      subtitle={t('host.updates.updateFailed', 'Update failed')}
      subtitleColor={colors.statusRed}
      detail={
        props.reason ? (
          <FailureDetails reason={props.reason} open={open} onToggle={() => setOpen(!open)} />
        ) : undefined
      }
      accessory={open ? <View style={styles.accessoryTop}>{tryAgain}</View> : tryAgain}
    />
  )
}

// A 44 pt target around the 18 pt line; the slop above covers only the status line, which takes no taps.
const TOGGLE_HIT_SLOP = { top: 13, bottom: 13, left: 8, right: 8 }

function FailureDetails(props: { reason: string; open: boolean; onToggle: () => void }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      <Pressable
        onPress={props.onToggle}
        hitSlop={TOGGLE_HIT_SLOP}
        accessibilityRole="button"
        accessibilityState={{ expanded: props.open }}
        style={({ pressed }) => [styles.toggle, pressed && pressedStyle]}
      >
        <Text style={styles.toggleText}>
          {props.open ? t('common.hideDetails', 'Hide details') : t('common.details', 'Details')}
        </Text>
      </Pressable>
      {props.open ? (
        <Text style={styles.reason} selectable>
          {props.reason}
        </Text>
      ) : null}
    </>
  )
}

// MobileBotTextButton's minimum height.
const ACCESSORY_HEIGHT = 32

const stylesSheet = themedStyleSheet((colors) => ({
  toggle: { alignSelf: 'flex-start' },
  // Try again's 32 pt centred on the title's 20 pt line, inside the row's padding.
  accessoryTop: {
    alignSelf: 'flex-start',
    marginTop: (type.rowTitle.lineHeight - ACCESSORY_HEIGHT) / 2
  },
  toggleText: { ...type.buttonCompact, color: colors.textSecondary },
  reason: {
    // Clear of most of the toggle's slop, so a press on the reason's first line selects text.
    marginTop: spacing.sm,
    fontFamily: typography.monoFamily,
    fontSize: 12,
    lineHeight: 17,
    color: colors.textSecondary
  }
}))
