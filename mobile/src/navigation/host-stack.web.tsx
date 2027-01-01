import {
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { StyleSheet, View, type ViewStyle } from 'react-native'
import { Navigator, usePathname } from 'expo-router'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { HOST_STACK_SCREENS, type HostStackAnimation } from './host-stack-screens'
import { isOverlayPageRoute } from '../new-workspace/overlay-page-route'
import { HOST_INDEX_ROUTE, ITEM_ONLY_PARAM } from './host-stack-navigation'
import { endStackDrag, runStackMotion } from './host-stack-motion.web'
import { useHostStackBackSwipe } from './use-host-stack-back-swipe.web'
import { readReduceMotion } from '../platform/accessibility/use-reduced-motion.web'
import { useShellOpenTarget } from './use-shell-open-target.web'
import { useNextScreenPreload } from './next-screen-preload.web'
import { useReportedPageLocation } from './use-reported-page-location.web'
import { trailOf } from './restore/route-trail'
import { HostSidebarShownContext } from '../layout/host-sidebar-reveal'
import {
  BackClaimScopeContext,
  RouteBackActiveContext,
  RouteBesideHostListContext,
  RouteLeftContext,
  RouteShownContext
} from './route-shown'
import {
  RouteScreenPaintProvider,
  reportAfterFirstPaint,
  useRouteScreenPaintReporter,
  type PageFrameScheduler
} from '../mobile-web-shell/bridge/page-lifecycle/page-first-paint'

// Expo native-stack’s web view ignores animation and switches display; reuse StackRouter with a view that retains popped screens through their exit slide.
export const HostStack = memo(function HostStack({ animation }: { animation: HostStackAnimation }) {
  const t = useMobileTranslation()
  return (
    <Navigator>
      {HOST_STACK_SCREENS.map(({ name, title }) => (
        <Navigator.Screen key={name} name={name} options={{ title: title(t) }} />
      ))}
      <HostStackContent animation={animation} />
    </Navigator>
  )
})

// Mount the view on the stack the shell's open target leaves, so it starts with only the target drawn.
function HostStackContent({ animation }: { animation: HostStackAnimation }) {
  const opening = useShellOpenTarget()
  useReportedPageLocation(trailOf(Navigator.useContext().state.routes), opening)
  return opening ? null : <HostStackView animation={animation} />
}

type NavigatorContext = ReturnType<typeof Navigator.useContext>
type Descriptors = NavigatorContext['descriptors']
type Routes = NavigatorContext['state']['routes']

type Transition =
  | Readonly<{ kind: 'push'; enteringKey: string; underKey: string }>
  | Readonly<{ kind: 'pop'; leaving: Routes[number]; descriptors: Descriptors }>

type Shown = Readonly<{
  routes: Routes
  descriptors: Descriptors
  transition: Transition | null
}>

const FRAMES: PageFrameScheduler = {
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (handle) => {
    cancelAnimationFrame(handle)
  }
}

function transitionBetween(previous: Shown, next: Routes): Transition | null {
  const previousTop = previous.routes.at(-1)
  const nextTop = next.at(-1)
  if (!previousTop || !nextTop || previousTop.key === nextTop.key) {
    return null
  }
  const nextKeys = next.map((route) => route.key)
  if (nextKeys.at(-2) === previousTop.key) {
    return { kind: 'push', enteringKey: nextTop.key, underKey: previousTop.key }
  }
  if (!nextKeys.includes(previousTop.key) && previous.routes.some((r) => r.key === nextTop.key)) {
    return { kind: 'pop', leaving: previousTop, descriptors: previous.descriptors }
  }
  return null
}

// A page opened only for its item replaces its bot's loading screen in place rather than sliding over it.
function showsAtOnce(top: Routes[number] | undefined, previous: Routes): boolean {
  if (!top?.params || !(ITEM_ONLY_PARAM in top.params)) {
    return false
  }
  return top.params[ITEM_ONLY_PARAM] === '1' && !previous.some((route) => route.key === top.key)
}

function HostStackView({ animation }: { animation: HostStackAnimation }) {
  const styles = useThemedStyles(stylesSheet)
  const { state, descriptors } = Navigator.useContext()
  const { routes } = state
  const [shown, setShown] = useState<Shown>({ routes, descriptors, transition: null })
  const nodes = useRef(new Map<string, HTMLElement>())
  const sidebarShown = useContext(HostSidebarShownContext)
  const paneRootKey = routes.find((route) => route.name !== HOST_INDEX_ROUTE)?.key
  // A stack that starts with routes beneath the top (the list under a shell-opened target, a rebuilt Back path) draws only the top until
  // a screen paints, so they don't compete. Then the next one down, and each further one as Back nears it.
  const [released, setReleased] = useState(routes.length === 1)
  const [lowest, setLowest] = useState(routes.length - 1)
  const release = useCallback(() => setReleased(true), [])

  // Derive during render so a pop’s first frame still contains its outgoing screen.
  if (shown.routes !== routes) {
    const moved = shown.routes.at(-1)?.key !== routes.at(-1)?.key
    const slides = moved && animation !== 'none' && !showsAtOnce(routes.at(-1), shown.routes)
    setShown({
      routes,
      descriptors,
      transition: !moved ? shown.transition : slides ? transitionBetween(shown, routes) : null
    })
  }

  const settle = useCallback(() => setShown((current) => ({ ...current, transition: null })), [])
  const { transition } = shown
  const beneath = Math.max(0, routes.length - 2)
  if (released && transition === null && beneath < lowest) {
    setLowest(beneath)
  }
  const topKey = routes.at(-1)?.key
  // The screen beneath a swipe the finger is moving, drawn as shown so its content (a chat) is there.
  const [swipeUnderKey, setSwipeUnderKey] = useState<string | null>(null)
  const swipeReleases = useHostStackBackSwipe({
    nodes: nodes.current,
    topKey,
    underKey: routes.at(-2)?.key,
    idle: transition === null && animation !== 'none',
    onFollowUnder: setSwipeUnderKey
  })
  const atRest = released && transition === null && swipeUnderKey === null
  useNextScreenPreload(atRest ? routes.at(-1)?.name : undefined)
  const underKey = transition?.kind === 'push' ? transition.underKey : swipeUnderKey
  // Keep one keyed sibling list so moving the leaving screen to the end preserves its mount.
  const slots = transition?.kind === 'pop' ? [...routes, transition.leaving] : routes
  // A Back before the gate releases still slides the leaving screen off, so the motion settles and taps come back.
  const leavingKey = transition?.kind === 'pop' ? transition.leaving.key : null
  const drawn = slots.filter(
    (route, index) => index >= lowest || route.key === topKey || route.key === leavingKey
  )

  // Start before paint so screens never flash at rest before sliding.
  useLayoutEffect(() => {
    if (transition === null) {
      return
    }
    const push = transition.kind === 'push'
    const release = push ? undefined : swipeReleases.take(transition.leaving.key)
    // Same task as the motion's first frame, so the screens never show at rest in between.
    if (release !== undefined) {
      endStackDrag(release.screens)
    }
    return runStackMotion({
      kind: transition.kind,
      moving: nodes.current.get(push ? transition.enteringKey : transition.leaving.key) ?? null,
      under: nodes.current.get((push ? transition.underKey : topKey) ?? '') ?? null,
      reducedMotion: readReduceMotion(),
      release: release?.drag,
      onSettled: settle
    })
  }, [transition, topKey, settle, swipeReleases])

  return (
    // Render descriptors bare like NavigatorSlot; NavigationContent cannot run in this view-only rerender.
    <View style={styles.stack}>
      {drawn.map((route) => {
        const leaving = transition?.kind === 'pop' && route.key === transition.leaving.key
        const descriptor = leaving ? transition.descriptors[route.key] : descriptors[route.key]
        return (
          <StackScreen
            key={route.key}
            routeKey={route.key}
            nodes={nodes.current}
            visible={route.key === topKey || leaving || route.key === underKey}
            leaving={leaving}
            onPainted={released ? null : release}
          >
            <RouteBackActiveContext value={route.key === topKey}>
              <RouteBesideHostListContext value={sidebarShown && route.key === paneRootKey}>
                {descriptor?.render()}
              </RouteBesideHostListContext>
            </RouteBackActiveContext>
          </StackScreen>
        )
      })}
      {/* Cover taps mid-slide so repeated row taps cannot push duplicate screens. Not pointer-events none:
          iOS WebKit never lets an iframe that loads under it scroll by touch (a pushed HTML preview). */}
      {transition ? <View style={styles.tapShield} testID="host-stack-tap-shield" /> : null}
    </View>
  )
}

function StackScreen({
  routeKey,
  nodes,
  visible,
  leaving,
  onPainted,
  children
}: {
  routeKey: string
  nodes: Map<string, HTMLElement>
  visible: boolean
  leaving: boolean
  onPainted: (() => void) | null
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const transparent = isOverlayPageRoute(usePathname())
  const leavingRef = useRef(leaving)
  useLayoutEffect(() => {
    leavingRef.current = leaving
  })
  const left = useCallback(() => leavingRef.current, [])
  const reportToDocument = useRouteScreenPaintReporter()
  const screenRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (screenRef.current !== null) {
      screenRef.current.inert = !visible
    }
  }, [visible])
  // Pass the screen's paint on to the document's one report, and learn it here too while the stack waits for it.
  const report = useCallback(() => {
    const cancelDocument = reportToDocument()
    if (onPainted === null) {
      return cancelDocument
    }
    const cancelOwn = reportAfterFirstPaint(FRAMES, onPainted)
    return () => {
      cancelDocument()
      cancelOwn()
    }
  }, [reportToDocument, onPainted])
  return (
    <View
      ref={(view: unknown) => {
        if (view instanceof HTMLElement) {
          screenRef.current = view
          view.inert = !visible
          nodes.set(routeKey, view)
        } else {
          screenRef.current = null
          nodes.delete(routeKey)
        }
      }}
      aria-hidden={!visible || undefined}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      style={[styles.screen, transparent && styles.transparent, visible ? null : styles.hidden]}
    >
      <RouteScreenPaintProvider report={report}>
        <BackClaimScopeContext value={routeKey}>
          <RouteLeftContext value={left}>
            <RouteShownContext value={visible}>{children}</RouteShownContext>
          </RouteLeftContext>
        </BackClaimScopeContext>
      </RouteScreenPaintProvider>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  stack: {
    flex: 1,
    overflow: 'hidden'
  },
  screen: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.bgBase
  },
  transparent: {
    backgroundColor: 'transparent'
  },
  tapShield: {
    ...StyleSheet.absoluteFill,
    // Above the screens even if one ever sets its own z-index.
    zIndex: 1
  },
  // Keep covered screens laid out instead of display:none so VirtualizedList/SectionList frames and scroll position survive Back on iOS WebKit; inert blocks focus and taps without pointer-events:none (see #48210).
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes CSS visibility through to DOM styles in .web.tsx.
  hidden: {
    visibility: 'hidden',
    opacity: 0
  } as ViewStyle
}))
