// The comment box's field and controls, as chat's composer lays them out: idle, one line between + and
// Send; in use, the field takes the box's full width above them, so a quote reads at full width. One tree
// either way, so focus and a held mic survive the change.
import { useRef, useState, type ReactNode, type RefObject } from 'react'
import { View, type TextInputInstance } from 'react-native'
import {
  COMPOSER_CONTROL_SIZE,
  COMPOSER_LINE_HEIGHT
} from '../../components/composer-input/composer-input-styles'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileBotItemCompactTextMeasure } from './MobileBotItemCompactTextMeasure'
import type { CompactTextMeasurement } from './bot-item-comment-box-expansion'

// The field's 2 pt text inset sits inside this, so its line centres on the 38 pt controls, as chat's pill.
const LINE_FIELD_TOP = (COMPOSER_CONTROL_SIZE - COMPOSER_LINE_HEIGHT) / 2 - 2

export function MobileBotItemCommentBoxRow({
  open,
  inputRef,
  text,
  onCompactMeasure,
  field,
  lead,
  trail
}: {
  /** Multi-line text, photos, or dictation: field takes full width above the controls. */
  open: boolean
  inputRef: RefObject<TextInputInstance | null>
  text: string
  /** Reports entered text and single-line reference heights at the compact (one-row) field width. */
  onCompactMeasure: (measurement: CompactTextMeasurement) => void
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
  const [compactWidth, setCompactWidth] = useState(0)
  const widthsRef = useRef({ row: 0, lead: 0, trail: 0 })
  const updateCompactWidth = () => {
    const { row, lead: leadW, trail: trailW } = widthsRef.current
    if (row > 0) {
      setCompactWidth(Math.max(0, row - leadW - trailW))
    }
  }
  // The idle field floats over the row, so the row reserves its height: a placeholder that wraps
  // (a long translation, large text) grows the box instead of spilling below it.
  const [idleFieldHeight, setIdleFieldHeight] = useState(0)
  return (
    <View
      onLayout={(event) => {
        widthsRef.current.row = event.nativeEvent.layout.width
        updateCompactWidth()
      }}
    >
      <MobileBotItemCompactTextMeasure
        inputRef={inputRef}
        text={text}
        width={compactWidth}
        onMeasure={onCompactMeasure}
      />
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
          open
            ? styles.actionsBelow
            : { minHeight: Math.max(COMPOSER_CONTROL_SIZE, idleFieldHeight + 2 * LINE_FIELD_TOP) }
        ]}
        pointerEvents="box-none"
      >
        <View
          style={lead ? styles.lead : null}
          onLayout={(event) => {
            const width = event.nativeEvent.layout.width
            widthsRef.current.lead = width
            setLeadWidth(width)
            updateCompactWidth()
          }}
        >
          {lead}
        </View>
        <View
          style={styles.trail}
          onLayout={(event) => {
            const width = event.nativeEvent.layout.width
            widthsRef.current.trail = width
            setTrailWidth(width)
            updateCompactWidth()
          }}
        >
          {trail}
        </View>
      </View>
    </View>
  )
}

/** The controls' row height, so every round control sits level with the others and the line. */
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
  lineField: { position: 'absolute', top: LINE_FIELD_TOP, width: 'auto', zIndex: 1 },
  actions: {
    minHeight: COMPOSER_CONTROL_SIZE,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  actionsBelow: { marginTop: spacing.sm },
  lead: { paddingEnd: spacing.sm },
  slot: { height: COMPOSER_CONTROL_SIZE, justifyContent: 'center' },
  trail: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingStart: spacing.sm
  }
}))
