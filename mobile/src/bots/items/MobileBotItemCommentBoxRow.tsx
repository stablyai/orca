// The comment box's field and controls, as chat's composer lays them out: idle, one line between + and
// Send; in use, the field takes the box's full width above them, so a quote reads at full width. One tree
// either way, so focus and a held mic survive the change.
import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import {
  COMPOSER_COMPACT_CONTROL_SIZE,
  MESSAGE_MIN_HEIGHT
} from '../../components/composer-input/composer-input-styles'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

export function MobileBotItemCommentBoxRow({
  open,
  field,
  lead,
  trail
}: {
  /** Focused, holding words or photos, or dictating. */
  open: boolean
  field: ReactNode
  /** The attach button, if the comment takes photos. */
  lead: ReactNode | null
  /** The mic, if any, and Send. */
  trail: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  // The controls' widths either side of the one-line field.
  const [leadWidth, setLeadWidth] = useState(0)
  const [trailWidth, setTrailWidth] = useState(0)
  // The idle field floats over the row, so the row reserves its height: a placeholder that wraps
  // (a long translation, large text) grows the box instead of spilling below it.
  const [idleFieldHeight, setIdleFieldHeight] = useState(0)
  return (
    <View>
      <View
        style={
          open
            ? [styles.field, styles.openField]
            : // Start and end, so the field stays between the controls in a right-to-left layout too.
              [styles.field, styles.lineField, { start: leadWidth, end: trailWidth }]
        }
        onLayout={open ? undefined : (event) => setIdleFieldHeight(event.nativeEvent.layout.height)}
      >
        {field}
      </View>
      {/* Its open middle passes taps to the one-line field above it. */}
      <View
        style={[
          styles.actions,
          open ? styles.actionsBelow : { minHeight: Math.max(MESSAGE_MIN_HEIGHT, idleFieldHeight) }
        ]}
        pointerEvents="box-none"
      >
        <View
          style={lead ? styles.lead : null}
          onLayout={(event) => setLeadWidth(event.nativeEvent.layout.width)}
        >
          {lead}
        </View>
        <View
          style={styles.trail}
          onLayout={(event) => setTrailWidth(event.nativeEvent.layout.width)}
        >
          {trail}
        </View>
      </View>
    </View>
  )
}

/** The compact send button's height, so a larger round control sits level with it and the line. */
export function MobileBotItemCommentBoxSlot({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.slot}>{children}</View>
}

const stylesSheet = themedStyleSheet((colors) => ({
  field: { width: '100%' },
  // Filled like the answer card's field so the typing area stands out from the card and comment cards above.
  openField: {
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.sm
  },
  // Over the action row, whose controls sit either side of it.
  lineField: { position: 'absolute', top: 0, width: 'auto', zIndex: 1 },
  actions: {
    minHeight: MESSAGE_MIN_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  actionsBelow: { marginTop: spacing.sm },
  lead: { paddingEnd: spacing.sm },
  slot: { height: COMPOSER_COMPACT_CONTROL_SIZE, justifyContent: 'center' },
  trail: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingStart: spacing.sm
  }
}))
