// The comment box's field and controls, as chat's composer lays them out: idle, one line between + and
// Send; in use, the field takes the box's full width above them, so a quote reads at full width. One tree
// either way, so focus and a held mic survive the change.
import { useRef, useState, type ReactNode, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import {
  COMPOSER_CONTROL_SIZE,
  COMPOSER_LINE_HEIGHT
} from '../../components/composer-input/composer-input-styles'
import { View } from '../../ui/primitives'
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
        // Open, filled like the answer card's field so the typing area stands out from the card and
        // comment cards above; idle, over the action row, whose controls sit either side of it.
        className={open ? 'w-full rounded-md bg-fill px-1 py-2' : 'absolute z-[1]'}
        style={
          open
            ? undefined
            : // Start and end, so the field stays between the controls in a right-to-left layout too.
              { top: LINE_FIELD_TOP, start: leadWidth, end: trailWidth }
        }
        onLayout={open ? undefined : (event) => setIdleFieldHeight(event.nativeEvent.layout.height)}
      >
        {field}
      </View>
      {/* Its open middle passes taps to the one-line field above it. */}
      <View
        className={
          open
            ? 'mt-2 flex-row items-center justify-between'
            : 'flex-row items-center justify-between'
        }
        style={{
          minHeight: open
            ? COMPOSER_CONTROL_SIZE
            : Math.max(COMPOSER_CONTROL_SIZE, idleFieldHeight + 2 * LINE_FIELD_TOP)
        }}
        pointerEvents="box-none"
      >
        <View
          className={lead ? 'pe-2' : undefined}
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
          className="flex-row items-center gap-2 ps-2"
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
  return (
    <View className="justify-center" style={{ height: COMPOSER_CONTROL_SIZE }}>
      {children}
    </View>
  )
}
