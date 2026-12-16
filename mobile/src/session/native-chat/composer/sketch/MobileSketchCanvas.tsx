import { memo, useMemo, useRef, useState } from 'react'
import { Modal, PanResponder, Pressable, View, type LayoutChangeEvent } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { Trash2, Undo2 } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { NavBarButton } from '../../../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { PickedMobileImage } from '../../../../platform/media-picking/media-picker-contract'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { encodeBase64Bytes } from '../../../../transport/encryption/base64-byte-codec'
import type { MobilePalette } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  encodeSketchPng,
  sketchRgbFromHex,
  type SketchRgb,
  type SketchSize
} from './sketch-png-encode'

// Palette roles, so the page and its inks follow the app's light or dark appearance.
const SKETCH_INK_ROLES = ['textPrimary', 'statusRed', 'accentBlue', 'agentDone'] as const
const SKETCH_PAGE_ROLE = 'chatCanvas'

/** A stroke names its ink by role, so a sketch redraws in the new colours if the appearance changes. */
type InkedStroke = {
  readonly id: number
  readonly ink: number
  readonly points: readonly number[]
}
type Drawing = { ink: number; points: number[]; originX: number; originY: number; nextId: number }

function sketchInks(colors: MobilePalette): readonly SketchRgb[] {
  return SKETCH_INK_ROLES.map((role) => sketchRgbFromHex(colors[role]))
}
const SKETCH_LINE_WIDTH = 3
const SKETCH_MIN_POINT_GAP = 1
const SWATCH_SIZE = 28

const rgb = ([red, green, blue]: SketchRgb): string => `rgb(${red}, ${green}, ${blue})`

/** Straight runs through the points, softened by curving through each midpoint. */
function sketchPathData(points: readonly number[]): string {
  const x = (index: number): number => points[index * 2]!
  const y = (index: number): number => points[index * 2 + 1]!
  const count = points.length >> 1
  if (count === 0) {
    return ''
  }
  if (count === 1) {
    // A zero-length line with round caps draws a tap's dot.
    return `M${x(0)} ${y(0)}L${x(0)} ${y(0)}`
  }
  let data = `M${x(0)} ${y(0)}`
  for (let index = 1; index < count - 1; index += 1) {
    data += `Q${x(index)} ${y(index)} ${(x(index) + x(index + 1)) / 2} ${(y(index) + y(index + 1)) / 2}`
  }
  return `${data}L${x(count - 1)} ${y(count - 1)}`
}

function SketchStrokePath({
  points,
  color
}: {
  points: readonly number[]
  color: SketchRgb
}): React.JSX.Element {
  return (
    <Path
      d={sketchPathData(points)}
      stroke={rgb(color)}
      strokeWidth={SKETCH_LINE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  )
}

// Finished strokes keep their identity, so a moving finger re-renders only the live one.
const FinishedSketchStroke = memo(SketchStrokePath)

type Props = {
  visible: boolean
  onClose: () => void
  /** The sketch as a PNG, ready for the same upload as a Photos pick. */
  onDone: (image: PickedMobileImage) => void
}

/** A full-screen freeform canvas whose drawing attaches to the message as an image. */
export function MobileSketchCanvas({ visible, onClose, onDone }: Props): React.JSX.Element {
  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      {/* Mounted per opening, so each sketch starts blank. */}
      {visible ? <SketchSurface onClose={onClose} onDone={onDone} /> : null}
    </Modal>
  )
}

function SketchSurface({ onClose, onDone }: Omit<Props, 'visible'>): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const inks = useMemo(() => sketchInks(colors), [colors])
  const [strokes, setStrokes] = useState<readonly InkedStroke[]>([])
  const [live, setLive] = useState<InkedStroke | null>(null)
  const [ink, setInk] = useState(0)
  const [size, setSize] = useState<SketchSize>({ width: 0, height: 0 })
  const drawing = useRef<Drawing>({ ink, points: [], originX: 0, originY: 0, nextId: 1 })
  drawing.current.ink = ink

  const responder = useMemo(() => {
    const publish = (): void => {
      setLive({ id: 0, ink: drawing.current.ink, points: [...drawing.current.points] })
    }
    const finish = (): void => {
      const { ink: drawn, points } = drawing.current
      if (points.length > 0) {
        const id = drawing.current.nextId
        drawing.current.nextId += 1
        setStrokes((current) => [...current, { id, ink: drawn, points }])
      }
      drawing.current.points = []
      setLive(null)
    }
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: ({ nativeEvent }) => {
        // Later moves can target another element on the page, so place them from the page origin.
        drawing.current.originX = nativeEvent.pageX - nativeEvent.locationX
        drawing.current.originY = nativeEvent.pageY - nativeEvent.locationY
        drawing.current.points = [nativeEvent.locationX, nativeEvent.locationY]
        publish()
      },
      onPanResponderMove: ({ nativeEvent }) => {
        const { points, originX, originY } = drawing.current
        const x = nativeEvent.pageX - originX
        const y = nativeEvent.pageY - originY
        const lastX = points.at(-2) ?? x
        const lastY = points.at(-1) ?? y
        if (points.length > 0 && Math.hypot(x - lastX, y - lastY) < SKETCH_MIN_POINT_GAP) {
          return
        }
        points.push(x, y)
        publish()
      },
      onPanResponderRelease: finish,
      onPanResponderTerminate: finish
    })
  }, [])

  const onLayout = ({ nativeEvent }: LayoutChangeEvent): void => {
    const { width, height } = nativeEvent.layout
    setSize((current) =>
      current.width === width && current.height === height ? current : { width, height }
    )
  }
  const empty = strokes.length === 0
  const attach = (): void => {
    const png = encodeSketchPng(
      strokes.map(({ ink: drawn, points }) => ({
        color: inks[drawn]!,
        width: SKETCH_LINE_WIDTH,
        points
      })),
      size,
      sketchRgbFromHex(colors[SKETCH_PAGE_ROLE])
    )
    const base64 = encodeBase64Bytes(png)
    onClose()
    onDone({ base64, mime: 'image/png' })
  }

  return (
    <View style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.header}>
        <SheetHeader
          title={t('chat.sketch.title', 'Sketch')}
          leading={{ label: t('chat.sketch.cancel', 'Cancel'), onPress: onClose }}
          trailing={{
            label: t('chat.sketch.attach', 'Attach'),
            onPress: attach,
            disabled: empty || size.width === 0
          }}
        />
      </View>
      <View
        style={styles.canvas}
        onLayout={onLayout}
        accessibilityLabel={t('chat.sketch.canvas', 'Drawing canvas')}
        testID="native-chat-sketch-canvas"
        {...responder.panHandlers}
      >
        {/* Touches land on the canvas itself, so their locations are its own. */}
        <Svg width="100%" height="100%" pointerEvents="none">
          {strokes.map((stroke) => (
            <FinishedSketchStroke
              key={stroke.id}
              points={stroke.points}
              color={inks[stroke.ink]!}
            />
          ))}
          {live ? <SketchStrokePath points={live.points} color={inks[live.ink]!} /> : null}
        </Svg>
      </View>
      <View style={styles.tools}>
        <View style={styles.inks}>
          {inks.map((color, index) => (
            <Pressable
              key={SKETCH_INK_ROLES[index]}
              accessibilityRole="radio"
              accessibilityState={{ selected: index === ink }}
              accessibilityLabel={t('chat.sketch.ink', 'Ink {{number}}', { number: index + 1 })}
              onPress={() => setInk(index)}
              style={[styles.swatchRing, index === ink && styles.swatchRingSelected]}
            >
              <View style={[styles.swatch, { backgroundColor: rgb(color) }]} />
            </Pressable>
          ))}
        </View>
        <View style={styles.edits}>
          <NavBarButton
            icon={Undo2}
            accessibilityLabel={t('chat.sketch.undo', 'Undo')}
            onPress={() => setStrokes((current) => current.slice(0, -1))}
            disabled={empty}
          />
          <NavBarButton
            icon={Trash2}
            accessibilityLabel={t('chat.sketch.clear', 'Clear')}
            onPress={() => setStrokes([])}
            disabled={empty}
          />
        </View>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1, backgroundColor: colors.sheetSurface },
  header: { paddingHorizontal: spacing.md },
  // The chat's own background, which Attach also paints into the image.
  canvas: {
    flex: 1,
    marginHorizontal: spacing.md,
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.separator,
    backgroundColor: colors[SKETCH_PAGE_ROLE],
    overflow: 'hidden'
  },
  tools: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md
  },
  inks: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  edits: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  swatchRing: {
    width: SWATCH_SIZE + spacing.sm,
    height: SWATCH_SIZE + spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center'
  },
  swatchRingSelected: { borderColor: colors.textPrimary },
  swatch: {
    width: SWATCH_SIZE,
    height: SWATCH_SIZE,
    borderRadius: radii.pill
  }
}))
