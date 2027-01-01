import { useEffect, useMemo, useState } from 'react'
import { StyleSheet } from 'react-native'
import { usePathname, useRouter } from 'expo-router'
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { projectedRelease } from '../../components/motion/gesture-release-motion'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useShownAfter } from '../../components/motion/use-shown-after'
import { navBarHeightAt } from '../../components/nav-bar/NavBar'
import { useAppInForeground } from '../../home/use-app-in-foreground'
import { useMobileScreenReaderOn } from '../../platform/accessibility/use-mobile-screen-reader-on'
import { MAX_PAGE_TEXT_SCALE } from '../../platform/web-document/page-text-scale'
import { spacing } from '../../theme/mobile-theme'
import { useSystemTextScale } from '../../theme/use-system-text-scale'
import { newWorkspaceOverlayHref } from '../new-workspace-overlay-route'
import { DismissOnceOpened } from './DismissOnceOpened'
import { SentWorkspacePill, useSentWorkspaceSheet } from './SentWorkspacePill'
import { markSentWorkspacesSeen, useSentWorkspaces, type SentWorkspace } from './sent-workspaces'
import { useOpenSessionHref } from './use-open-session-href'

// Home has a tray; the rest are steps to finish first, and the news waits for what comes after.
const HOLDS = /^\/($|new-workspace|pair|mobile-onboarding|sign-in|open-computer)/
// Lets the screen settle, and a tray that is coming into view speak instead.
const SETTLE_MS = 300
// A send is only confirmed; a failure takes reading. The tray keeps them all afterwards.
const STAYS_MS = { creating: 2_500, ready: 6_000, failed: 10_000 } as const
const SWIPED_AWAY = 20

/** The tray's pill, under the header for a moment on a screen without a tray, when a workspace sent from here changes. */
export function SentWorkspaceVisit() {
  const pathname = usePathname()
  const sent = useSentWorkspaces()
  const staying = sent.filter((entry) => !entry.leaving)
  const stayingNews = staying.filter((entry) => entry.news)
  // Keeps what it said while it fades.
  const news = stayingNews.length > 0 ? stayingNews : sent.filter((entry) => entry.news)
  const inForeground = useAppInForeground(true)
  const shown = useShownAfter(news.length > 0 && inForeground && !HOLDS.test(pathname), SETTLE_MS)
  const router = useRouter()
  const { sheet, ...pill } = useSentWorkspaceSheet(staying, {
    onOpen: useOpenSessionHref(),
    onEdit: (hostId) =>
      router.push(newWorkspaceOverlayHref([hostId], { overHost: pathname.startsWith('/h/') }))
  })
  return (
    <>
      {staying.length > 0 ? <DismissOnceOpened /> : null}
      {shown ? <VisitingPill {...pill} news={news} /> : null}
      {sheet}
    </>
  )
}

function VisitingPill({
  news,
  ...pill
}: Omit<ReturnType<typeof useSentWorkspaceSheet>, 'sheet'> & { news: readonly SentWorkspace[] }) {
  const insets = useSafeAreaInsets()
  const barHeight = navBarHeightAt(Math.min(useSystemTextScale(), MAX_PAGE_TEXT_SCALE))
  const readerOn = useMobileScreenReaderOn()
  const [held, setHeld] = useState(false)
  const drag = useSharedValue(0)
  // Names what it says, so more news brings back a pill on its way out.
  const said = news.map(({ id, state }) => `${id}:${state.kind}`).join()
  const [left, setLeft] = useState<string | null>(null)
  const leaving = left === said || pill.expanded || news.every((entry) => entry.leaving)
  const staysMs = Math.max(...news.map(({ state }) => STAYS_MS[state.kind]))
  useEffect(() => {
    if (leaving) {
      const ids = said.split(',').map((entry) => Number.parseInt(entry, 10))
      const gone = setTimeout(() => markSentWorkspacesSeen(ids), MOTION_ROLES.toastOut.opacityMs)
      return () => clearTimeout(gone)
    }
    if (!held) {
      drag.value = withTiming(0)
    }
    // A screen reader's user may need longer than any clock to reach it.
    if (held || readerOn) {
      return undefined
    }
    const timer = setTimeout(() => setLeft(said), staysMs)
    return () => clearTimeout(timer)
  }, [drag, held, leaving, readerOn, said, staysMs])

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-8, 8])
        .onBegin(() => {
          runOnJS(setHeld)(true)
        })
        .onUpdate((event) => {
          drag.value = Math.min(0, event.translationY)
        })
        .onEnd((event) => {
          if (projectedRelease(drag.value, event.velocityY) < -SWIPED_AWAY) {
            runOnJS(setLeft)(said)
          }
        })
        .onFinalize(() => {
          runOnJS(setHeld)(false)
        }),
    [drag, said]
  )
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const dragged = useAnimatedStyle(() => ({ transform: [{ translateY: drag.value }] }), [drag])
  return (
    // Its own root: no gesture root sits above the app's stack.
    <GestureHandlerRootView
      pointerEvents="box-none"
      style={[styles.anchor, { top: insets.top + barHeight + spacing.sm }]}
    >
      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.pill, dragged]}>
          <SentWorkspacePill {...pill} sent={news} leaving={leaving} fromAbove />
        </Animated.View>
      </GestureDetector>
    </GestureHandlerRootView>
  )
}

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    zIndex: 1,
    alignItems: 'center'
  },
  pill: { maxWidth: '100%' }
})
