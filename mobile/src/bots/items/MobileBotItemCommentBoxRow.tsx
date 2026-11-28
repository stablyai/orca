// The comment box's field and controls, as chat's composer lays them out: idle, one line between + and
// Send; in use, the field takes the box's full width above them, so a quote reads at full width. One tree
// either way, so focus and a held mic survive the change.
import { useCallback, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import {
  COMPOSER_COMPACT_CONTROL_SIZE,
  MESSAGE_MIN_HEIGHT
} from '../../components/composer-input/composer-input-styles'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

// One line is MESSAGE_MIN_HEIGHT (30 pt), two lines is 48 pt; cross to two rows past one line.
const WRAP_HEIGHT_THRESHOLD = MESSAGE_MIN_HEIGHT + 4
// Collapse back to one row once text shrinks safely below the wrap length, avoiding width-toggle flicker.
const COLLAPSE_LENGTH_RATIO = 0.7

function collapseLengthFor(wrappedAt: number): number {
  return Math.max(0, Math.floor(wrappedAt * COLLAPSE_LENGTH_RATIO) - 1)
}

/** Tracks when the comment box should switch between its one-row pill and its two-row card. */
export function useCommentBoxRowExpansion(
  key: string,
  text: string,
  forceOpen: boolean
): {
  open: boolean
  onFieldHeight: (contentHeight: number) => void
} {
  const [wrappedAtLength, setWrappedAtLength] = useState<number | null>(null)
  const [tallWhileClosed, setTallWhileClosed] = useState(false)
  const [tallWhileOpen, setTallWhileOpen] = useState(false)
  const [prevKey, setPrevKey] = useState(key)
  const [prevText, setPrevText] = useState(text)
  const hasNewline = text.includes('\n')

  if (prevKey !== key) {
    setPrevKey(key)
    setWrappedAtLength(null)
    setTallWhileClosed(false)
    setTallWhileOpen(false)
  }
  if (prevText !== text) {
    setPrevText(text)
    if (text === '') {
      setWrappedAtLength(null)
      setTallWhileOpen(false)
    } else if (wrappedAtLength === null && !hasNewline && !forceOpen && tallWhileClosed) {
      setWrappedAtLength(text.length)
    } else if (
      wrappedAtLength !== null &&
      !hasNewline &&
      !tallWhileOpen &&
      text.length <= collapseLengthFor(wrappedAtLength)
    ) {
      setWrappedAtLength(null)
    }
  }

  const open = wrappedAtLength !== null || hasNewline || forceOpen

  const onFieldHeight = useCallback(
    (contentHeight: number) => {
      const tall = contentHeight > WRAP_HEIGHT_THRESHOLD
      if (!open) {
        if (tall !== tallWhileClosed) {
          setTallWhileClosed(tall)
        }
        if (tallWhileOpen) {
          setTallWhileOpen(false)
        }
        if (text !== '' && tall) {
          setWrappedAtLength(text.length)
        }
        return
      }
      if (tall !== tallWhileOpen) {
        setTallWhileOpen(tall)
      }
      if (wrappedAtLength === null || hasNewline || tall) {
        return
      }
      if (text.length <= collapseLengthFor(wrappedAtLength)) {
        setWrappedAtLength(null)
      }
    },
    [open, text, wrappedAtLength, hasNewline, tallWhileClosed, tallWhileOpen]
  )

  return { open, onFieldHeight }
}

export function MobileBotItemCommentBoxRow({
  open,
  onFieldHeight,
  field,
  lead,
  trail
}: {
  /** Multi-line text, photos, or dictation: field takes full width above the controls. */
  open: boolean
  /** Reports the field's content height (excluding openField padding) on layout changes. */
  onFieldHeight?: (height: number) => void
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
        onLayout={(event) => {
          const height = event.nativeEvent.layout.height
          if (!open) {
            setIdleFieldHeight(height)
          }
          onFieldHeight?.(open ? height - 2 * spacing.sm : height)
        }}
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
