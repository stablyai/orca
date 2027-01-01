import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PixelRatio, StyleSheet, View, type ViewStyle } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue
} from 'react-native-reanimated'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { triggerSelection } from '../../platform/haptics/haptics'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import {
  lensBarStylesSheet,
  splitBarStyle,
  type LensBarProps,
  type LensLook
} from './lens-bar-shared'

const ON_BAR: LensLook = { inLens: false, lifted: false }
const LIFTED: LensLook = { inLens: false, lifted: true }

// The page's lens (use-lens.web.ts) in the app's own springs: stiffness is omega², damping 2·zeta·omega.
const spring = (omega: number, zeta: number) => ({
  stiffness: omega * omega,
  damping: 2 * zeta * omega,
  mass: 1,
  reduceMotion: ReduceMotion.Never
})
const GLIDE = spring(20, 0.84)
const REACH = spring(28, 0.9)
// Under a finger it only trails a little.
const FOLLOW = spring(46, 1)
const LIFT = spring(26, 0.72)
const SET_DOWN = spring(19, 0.95)
const SWELL_PX = 15
const LENS_REACH = { x: 11, y: 9 } as const
const ITEM_ZOOM = 1.1
const IN_LENS: LensLook = { inLens: true, lifted: true, zoom: ITEM_ZOOM }
const DRAG_SLOP_PX = 6
const OVERDRAG_PX = 7
/** A pick that did not change the selection (it opened something) sends the pill home. */
const UNPICKED_MS = 450

const PIXELS = PixelRatio.get()
/** On a whole pixel: iOS drops columns out of text a clipped view holds in between. */
function onPixel(at: number): number {
  'worklet'
  return Math.round(at * PIXELS) / PIXELS
}

type Size = { width: number; height: number }

/** How each layer follows the pill's place, width and lift. */
function useLensStyles(args: {
  size: Size
  padding: number
  bleed: number
  x: SharedValue<number>
  w: SharedValue<number>
  lift: SharedValue<number>
}) {
  const { size, padding, bleed, x, w, lift } = args
  const lensHeight = size.height - 2 * padding + 2 * LENS_REACH.y
  // Only the ground: scaled, the names and icons on it would go soft.
  const barStyle = useAnimatedStyle(
    () => ({
      transform: [{ scale: size.width > 0 ? 1 + (SWELL_PX / size.width) * lift.value : 1 }]
    }),
    [lift, size.width]
  )
  const pillStyle = useAnimatedStyle(
    () => ({
      width: w.value + 2 * bleed,
      opacity: Math.max(0, 1 - lift.value * 1.6),
      transform: [{ translateX: x.value }, { scale: 1 + lift.value * 0.1 }]
    }),
    [bleed, lift, w, x]
  )
  const veilStyle = useAnimatedStyle(
    () => ({ opacity: Math.min(1, Math.max(0, lift.value)) }),
    [lift]
  )
  const lensStyle = useAnimatedStyle(() => {
    const up = Math.max(0, lift.value)
    const pill = w.value + 2 * bleed
    const width = onPixel(pill + 2 * LENS_REACH.x)
    return {
      width,
      opacity: Math.min(1, up * 2.4),
      transform: [
        { translateX: onPixel(padding + x.value - LENS_REACH.x) },
        { translateY: onPixel((size.height - lensHeight) / 2) },
        { scaleX: (pill / width) * (1 - up) + up },
        { scaleY: ((size.height - 2 * padding) / lensHeight) * (1 - up) + up }
      ]
    }
  }, [bleed, lift, padding, w, x, lensHeight, size.height])
  const copyStyle = useAnimatedStyle(() => {
    const pill = w.value + 2 * bleed
    const middle = padding + x.value + pill / 2
    return {
      transform: [
        { translateX: onPixel(pill / 2 + LENS_REACH.x - middle * ITEM_ZOOM) },
        { translateY: onPixel(lensHeight / 2 - (size.height / 2) * ITEM_ZOOM) }
      ]
    }
  }, [bleed, padding, w, x, lensHeight, size.height])
  return { lensHeight, barStyle, pillStyle, veilStyle, lensStyle, copyStyle }
}

/**
 * A row of choices with a pill under the picked one. Touched, the pill lifts into a lens that follows
 * the finger, with the items drawn larger inside it. The page's version (LensBar.web.tsx) also bends
 * them at the rim, which takes an SVG filter the app doesn't have.
 */
export function LensBar(props: LensBarProps) {
  const { bleed = 0, padding, selected, count, disabled = false, chases = false } = props
  const shared = useThemedStyles(lensBarStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  const [lifted, setLifted] = useState(false)
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
  })
  const even = count > 0 ? Math.max(0, (size.width - 2 * (padding + bleed)) / count) : 0
  const widthsKey = props.itemWidths?.join() ?? ''
  /** Each item's place in the row, as the worklets read it. */
  const boxes = useMemo(() => {
    const widths = widthsKey === '' ? [] : widthsKey.split(',').map(Number)
    let left = 0
    return Array.from({ length: count }, (_, index) => {
      const width = widths.length === count ? (widths[index] ?? even) : even
      const box = { left, width }
      left += width
      return box
    })
  }, [widthsKey, count, even])
  const ready = size.width > 0 && boxes.every((box) => box.width > 0) && count > 0
  const home = boxes[Math.max(selected, 0)]
  const homeLeft = home?.left ?? 0
  const homeWidth = home?.width ?? 0

  const x = useSharedValue(homeLeft)
  const w = useSharedValue(homeWidth)
  const lift = useSharedValue(0)
  const over = useSharedValue(-1)
  const start = useSharedValue(-1)
  const [timer] = useState<{ home?: ReturnType<typeof setTimeout> }>(() => ({}))
  const placed = useRef(false)
  useEffect(() => {
    if (!ready) {
      return
    }
    // This is home as it is now; a pending trip there knows only the old place.
    clearTimeout(timer.home)
    const glides = placed.current && !reduceMotion
    x.value = glides ? withSpring(homeLeft, GLIDE) : homeLeft
    w.value = glides ? withSpring(homeWidth, GLIDE) : homeWidth
    placed.current = true
  }, [homeLeft, homeWidth, ready, reduceMotion, timer, w, x])

  useEffect(() => () => clearTimeout(timer.home), [timer])
  const pick = useCallback(
    (index: number) => {
      const now = latest.current
      if (index !== now.selected) {
        now.onPick(index)
      }
    },
    [latest]
  )
  const settleHome = useCallback(() => {
    clearTimeout(timer.home)
    timer.home = setTimeout(() => {
      const box = boxes[Math.max(latest.current.selected, 0)]
      if (box) {
        x.value = withSpring(box.left, GLIDE)
        w.value = withSpring(box.width, GLIDE)
      }
    }, UNPICKED_MS)
  }, [boxes, latest, timer, w, x])

  const gesture = useMemo(() => {
    const indexAt = (at: number): number => {
      'worklet'
      const inRow = at - padding - bleed
      const index = boxes.findIndex((box) => inRow < box.left + box.width)
      return index === -1 ? boxes.length - 1 : index
    }
    const goTo = (index: number, how: typeof GLIDE): void => {
      'worklet'
      const box = boxes[index]
      if (box) {
        x.value = withSpring(box.left, how)
        w.value = withSpring(box.width, how)
      }
    }
    const last = boxes.at(-1)
    const rowWidth = last ? last.left + last.width : 0
    return Gesture.Pan()
      .enabled(!disabled && !reduceMotion && ready)
      .activeOffsetX([-DRAG_SLOP_PX, DRAG_SLOP_PX])
      .failOffsetY([-14, 14])
      .onBegin((event) => {
        const index = indexAt(event.x)
        start.value = index
        over.value = index
        if (!chases && index !== selected) {
          return
        }
        goTo(index, REACH)
        lift.value = withSpring(1, LIFT)
        runOnJS(setLifted)(true)
      })
      .onUpdate((event) => {
        lift.value = withSpring(1, LIFT)
        const index = indexAt(event.x)
        const width = boxes[index]?.width ?? 0
        const left = event.x - padding - bleed - width / 2
        const room = rowWidth - width
        const past = left < 0 ? left : left > room ? left - room : 0
        const give = Math.sign(past) * OVERDRAG_PX * (1 - Math.exp(-Math.abs(past) / 40))
        x.value = withSpring(Math.min(Math.max(left, 0), room) + give, FOLLOW)
        w.value = withSpring(width, GLIDE)
        if (index !== over.value) {
          over.value = index
          runOnJS(triggerSelection)()
        }
      })
      .onEnd((event, success) => {
        if (success) {
          runOnJS(pick)(indexAt(event.x))
        }
      })
      .onFinalize((_event, success) => {
        // A tap ends here too: its button presses itself, and the pill is already on the way.
        goTo(success ? over.value : chases ? start.value : selected, GLIDE)
        lift.value = withSpring(0, SET_DOWN)
        runOnJS(setLifted)(false)
        runOnJS(settleHome)()
      })
  }, [
    bleed,
    boxes,
    chases,
    disabled,
    lift,
    over,
    padding,
    pick,
    ready,
    reduceMotion,
    selected,
    settleHome,
    start,
    w,
    x
  ])

  const { lensHeight, barStyle, pillStyle, veilStyle, lensStyle, copyStyle } = useLensStyles({
    size,
    padding,
    bleed,
    x,
    w,
    lift
  })
  const { paint, layout } = splitBarStyle(props.style)
  return (
    <GestureDetector gesture={gesture}>
      <View
        ref={props.barRef}
        collapsable={false}
        style={layout}
        accessibilityRole={props.accessibilityRole}
        accessibilityLabel={props.accessibilityLabel}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout
          setSize((was) => (was.width === width && was.height === height ? was : { width, height }))
          props.onLayout?.(event)
        }}
      >
        <Animated.View pointerEvents="none" style={[styles.ground, paint, barStyle]}>
          <Animated.View style={[styles.veil, veilStyle]} />
          {ready && selected >= 0 ? (
            <Animated.View
              style={[shared.pill, { left: padding, top: padding, bottom: padding }, pillStyle]}
            />
          ) : null}
        </Animated.View>
        <View style={[shared.row, { paddingHorizontal: bleed }]}>
          {props.children(lifted ? LIFTED : ON_BAR)}
        </View>
        {ready && !disabled ? (
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.lens, { height: lensHeight, borderRadius: lensHeight / 2 }, lensStyle]}
          >
            <Animated.View
              style={[
                styles.copy,
                {
                  width: size.width * ITEM_ZOOM,
                  height: size.height * ITEM_ZOOM,
                  paddingHorizontal: (bleed + padding) * ITEM_ZOOM
                },
                copyStyle
              ]}
            >
              {props.children(IN_LENS)}
            </Animated.View>
            <View style={[styles.rim, { borderRadius: lensHeight / 2 }]} />
          </Animated.View>
        ) : null}
      </View>
    </GestureDetector>
  )
}

const stylesSheet = themedStyleSheet((_colors, scheme) => {
  const dark = scheme === 'dark'
  const topLeft: ViewStyle = { position: 'absolute', left: 0, top: 0 }
  return {
    ground: StyleSheet.absoluteFill,
    // A lifted bar brightens under the lens.
    veil: {
      ...StyleSheet.absoluteFill,
      borderRadius: 999,
      backgroundColor: dark ? 'rgba(255, 255, 255, 0.11)' : 'rgba(255, 255, 255, 0.85)'
    },
    lens: { ...topLeft, overflow: 'hidden', backgroundColor: dark ? '#3a3a3b' : '#ffffff' },
    copy: { ...topLeft, flexDirection: 'row' },
    rim: {
      ...StyleSheet.absoluteFill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: dark ? 'rgba(255, 255, 255, 0.28)' : 'rgba(0, 0, 0, 0.28)',
      boxShadow: dark
        ? 'inset 2px 1px 3px rgba(255, 110, 60, 0.16), inset -2px -1px 3px rgba(60, 130, 255, 0.24)'
        : 'inset 2px 1px 4px rgba(255, 150, 60, 0.18), inset -2px -1px 4px rgba(40, 160, 255, 0.22), inset 0px 4px 8px rgba(0, 0, 0, 0.09)'
    }
  }
})
