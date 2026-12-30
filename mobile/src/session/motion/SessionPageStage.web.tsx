import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { StyleSheet, View, type HostInstance, type ViewStyle } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { runPageMotion, takeOverPageMotion } from '../../components/motion/page-motion.web'
import { EASE_OUT_CSS } from '../../components/motion/sheet-motion-values'
import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileSessionTabMark } from '../tabs/MobileSessionTabMark'
import type { MobileSessionTabSummary } from '../tabs/mobile-session-tab-rows'
import { BeforeChange } from './BeforeChange'
import {
  SessionLooks,
  showSessionLook,
  takeSessionLook,
  type SessionLook
} from './session-look.web'
import type { SessionPageStageProps } from './SessionPageStage'

export type { SessionPageStageProps } from './SessionPageStage'

type Shown = Pick<SessionPageStageProps, 'tabId' | 'view' | 'opening'>
/** What lies over the page as it changes, and fades off it. */
type Cover = {
  look: SessionLook | null
  row: MobileSessionTabSummary | null
  from: number
  delay: number
}

// A tab swiped to keeps its last look until the slide is nearly over, so nothing pops in on the way.
const SWIPED_LOOK_HOLD_MS = 200
const PEEK_MARK_SIZE = 28

/**
 * The session's page under the top bar. A swipe on the bar moves it with the title, beside the next
 * tab's last look; an agent's chat and terminal cross-fade with their bars, as a new tab does with
 * the one that stood in for it.
 */
export function SessionPageStage({
  motion,
  tabId,
  view,
  opening,
  children
}: SessionPageStageProps) {
  const ground = useMobileColors().chatCanvas
  const { offset, width } = motion
  const pageRef = useRef<HostInstance>(null)
  const coverRef = useRef<HostInstance>(null)
  const [looks] = useState(() => new SessionLooks())
  const [cover, setCover] = useState<Cover | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const peek = useSyncExternalStore(motion.subscribePeek, motion.getPeek, motion.getPeek)
  const moving = useAnimatedStyle(
    () => ({ transform: offset.value === 0 ? [] : [{ translateX: offset.value }] }),
    [offset]
  )
  const lookOf = (id: string) => looks.get(id, size.width, size.height, ground)

  const onBefore = (from: Shown, to: Shown): Cover | 'none' | null => {
    if (from.tabId === to.tabId && from.view === to.view) {
      return null
    }
    const page: unknown = pageRef.current
    const look = page instanceof HTMLElement ? takeSessionLook(page) : null
    const swiped = to.tabId !== null && motion.arriving.current?.tabId === to.tabId
    if (from.tabId === to.tabId || (from.opening && !swiped)) {
      const fading: unknown = coverRef.current
      // Turned back half way: it starts from the mix on screen.
      const shown = fading instanceof HTMLElement ? 1 - Number(getComputedStyle(fading).opacity) : 1
      return look ? { look, row: null, from: shown, delay: 0 } : 'none'
    }
    if (look && from.tabId) {
      looks.keep(from.tabId, look, ground)
    }
    if (!to.tabId || !swiped) {
      return 'none'
    }
    if (readReduceMotion()) {
      return look ? { look, row: null, from: 1, delay: 0 } : 'none'
    }
    const kept = lookOf(to.tabId)
    const row = motion.getPeek()?.row ?? null
    return { look: kept, row, from: 1, delay: kept ? SWIPED_LOOK_HOLD_MS : 0 }
  }

  return (
    <View
      style={styles.stage}
      onLayout={(event) => {
        const next = event.nativeEvent.layout
        width.value = next.width
        setSize((last) =>
          last.width === next.width && last.height === next.height
            ? last
            : { width: next.width, height: next.height }
        )
      }}
    >
      <Animated.View ref={pageRef} style={[styles.page, peek && LIFTED, moving]}>
        {children}
      </Animated.View>
      {cover ? (
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, moving]}>
          <FadingCover
            ref={coverRef}
            cover={cover}
            ground={ground}
            onGone={() => setCover((now) => (now === cover ? null : now))}
          />
        </Animated.View>
      ) : null}
      {peek ? (
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, peek.place === 1 ? styles.after : styles.before, moving]}
        >
          <TabLook look={lookOf(peek.row.tab.id)} row={peek.row} ground={ground} />
        </Animated.View>
      ) : null}
      <BeforeChange
        value={{ tabId, view, opening }}
        onBefore={onBefore}
        onAfter={(next) => setCover(next === 'none' ? null : next)}
      />
    </View>
  )
}

function FadingCover({
  ref,
  cover,
  ground,
  onGone
}: {
  ref: React.RefObject<HostInstance | null>
  cover: Cover
  ground: string
  onGone: () => void
}) {
  const gone = useRef(onGone)
  useLayoutEffect(() => {
    gone.current = onGone
  })
  useLayoutEffect(() => {
    const node: unknown = ref.current
    if (!(node instanceof HTMLElement)) {
      return undefined
    }
    runPageMotion(node, {
      from: { opacity: cover.from },
      to: { opacity: 0 },
      timing: {
        duration: MOTION_ROLES.contentSwap.crossfadeMs,
        easing: EASE_OUT_CSS,
        delay: cover.delay
      },
      onSettled: () => gone.current()
    })
    return () => takeOverPageMotion(node)
  }, [cover, ref])
  return (
    <View ref={ref} style={StyleSheet.absoluteFill}>
      <TabLook look={cover.look} row={cover.row} ground={ground} />
    </View>
  )
}

/** A tab as it last looked, or its mark alone while nothing of it is known. */
function TabLook({
  look,
  row,
  ground
}: {
  look: SessionLook | null
  row: MobileSessionTabSummary | null
  ground: string
}) {
  const hostRef = useRef<HostInstance>(null)
  useLayoutEffect(() => {
    const host: unknown = hostRef.current
    return look && host instanceof HTMLElement ? showSessionLook(look, host) : undefined
  }, [look])
  return (
    <>
      <View ref={hostRef} style={[StyleSheet.absoluteFill, { backgroundColor: ground }]} />
      {look || !row ? null : (
        <View style={[StyleSheet.absoluteFill, styles.mark]}>
          <MobileSessionTabMark row={row} size={PEEK_MARK_SIZE} />
        </View>
      )}
    </>
  )
}

// react-native-web passes willChange through; ViewStyle doesn't name it.
const LIFTED: ViewStyle & { willChange: string } = { willChange: 'transform' }

const styles = StyleSheet.create({
  stage: { flex: 1, minHeight: 0, overflow: 'hidden' },
  page: { flex: 1, minHeight: 0 },
  before: { left: '-100%', right: '100%' },
  after: { left: '100%', right: '-100%' },
  mark: { alignItems: 'center', justifyContent: 'center' }
})
