import { useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ListRow } from '../../../components/list/ListGroup'
import { MobileBotTextButton, TEXT_BUTTON_HIT_SLOP } from '../../../bots/core/MobileBotTextButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, type } from '../../../theme/mobile-theme'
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
      accessory={
        // One wrapper either way, so Try again never remounts; its bounds hold the button's slop.
        <View style={[styles.accessory, open && styles.accessoryTop]}>
          <MobileBotTextButton
            accent
            label={t('host.updates.tryAgain', 'Try again')}
            disabled={!props.online}
            onPress={props.onTryAgain}
          />
        </View>
      }
    />
  )
}

// Padding that grows the 18 pt line to a 44 pt target in layout, not hitSlop: slop can fall outside
// the row's text column (where Android drops it) and the web ignores it.
const TOGGLE_EXTEND = (44 - type.buttonCompact.lineHeight) / 2

function FailureDetails(props: { reason: string; open: boolean; onToggle: () => void }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      <Pressable
        onPress={props.onToggle}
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

const stylesSheet = themedStyleSheet((colors) => ({
  toggle: {
    alignSelf: 'flex-start',
    // The extension above lies over the status line, which takes no taps; the one below is real space.
    marginTop: -TOGGLE_EXTEND,
    paddingVertical: TOGGLE_EXTEND,
    // A short label (two characters in Chinese or Japanese) still leaves a 44 pt wide target.
    minWidth: 44
  },
  // Room for Try again's slop inside the wrapper, so touches there still reach it.
  accessory: {
    paddingVertical: TEXT_BUTTON_HIT_SLOP.top,
    marginVertical: -TEXT_BUTTON_HIT_SLOP.top
  },
  // Open, Try again tops the row with the title. Its wrapper's top is the row's top edge, so the
  // slop above the button ends there and never reaches the row above.
  accessoryTop: { alignSelf: 'flex-start' },
  toggleText: { ...type.buttonCompact, color: colors.textSecondary },
  reason: {
    ...type.codeDense,
    color: colors.textSecondary
  }
}))
