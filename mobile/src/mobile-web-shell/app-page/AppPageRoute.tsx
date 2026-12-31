import { useEffect, useMemo, useState, type ComponentType } from 'react'
import { StyleSheet, View } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import { peekSettledHostList } from '../../host-catalog/host-list-load-sharing'
import { useHomeSparePage } from '../../home/use-home-spare-page'
import { AppPageScreen } from './AppPageScreen'
import type { AppPageGeneration } from './app-page-generation'
import { appPageShownFor, refuseAppPageScreen } from './shared-app-page'

const { crossfadeMs, spinnerDelayMs } = MOTION_ROLES.contentSwap

/**
 * One of the app's own screens, drawn by the page that draws Home, or by the app's copy when it cannot.
 * The app's copy also covers the page until it has drawn, so the screen slides in whole.
 */
export function AppPageRoute(props: {
  pathname: string
  params?: Record<string, string>
  builtIn: ComponentType
  requiredGrant?: string
}) {
  const { pathname, builtIn: BuiltIn, requiredGrant } = props
  const [page, setPage] = useState(() => {
    const candidate = appPageShownFor(pathname)
    // An older page can still draw Home and the other settings screens.
    return requiredGrant === undefined || candidate?.routeGrants.includes(requiredGrant)
      ? candidate
      : null
  })
  const [cover, setCover] = useState<'shown' | 'painted' | 'leaving' | 'gone'>('shown')
  useEffect(() => {
    if (cover === 'shown' || cover === 'gone') {
      return undefined
    }
    // The page reads its values just after it draws, so they are in before it is seen.
    const painted = cover === 'painted'
    const timer = setTimeout(
      () => setCover(painted ? 'leaving' : 'gone'),
      painted ? spinnerDelayMs : crossfadeMs
    )
    return () => clearTimeout(timer)
  }, [cover])
  const covered = page === null || cover === 'shown' || cover === 'painted'
  const fade = useMotionState(
    { opacity: covered ? 1 : 0 },
    { duration: crossfadeMs, curve: EASE_OUT }
  )
  return (
    <View style={styles.fill}>
      {page === null ? null : (
        <PageScreen
          pathname={pathname}
          {...(props.params === undefined ? {} : { params: props.params })}
          page={page}
          onPainted={() => setCover((now) => (now === 'shown' ? 'painted' : now))}
          onFailed={(reason) => {
            console.warn('[app-page] showing the built-in screen', { pathname, reason })
            refuseAppPageScreen(pathname, page.buildId)
            setPage(null)
          }}
        />
      )}
      {page !== null && cover === 'gone' ? null : (
        <MotionView
          ref={fade.ref}
          style={[StyleSheet.absoluteFill, fade.style]}
          pointerEvents={covered ? 'auto' : 'none'}
          // Screen readers get only the copy that stays.
          accessibilityElementsHidden={page !== null}
          importantForAccessibility={page === null ? 'auto' : 'no-hide-descendants'}
          // Once touched, this copy stays: swapping it would lose what the person is doing.
          onTouchStart={covered && page !== null ? () => setPage(null) : undefined}
        >
          <BuiltIn />
        </MotionView>
      )}
    </View>
  )
}

function PageScreen(props: {
  pathname: string
  params?: Record<string, string>
  page: AppPageGeneration
  onPainted: () => void
  onFailed: (reason: string) => void
}) {
  // The next screen opened from here finds a page already started, as from Home.
  const hostIds = useMemo(() => peekSettledHostList()?.catalog.map(({ id }) => id) ?? [], [])
  useHomeSparePage(hostIds)
  return (
    <AppPageScreen
      pathname={props.pathname}
      {...(props.params === undefined ? {} : { params: props.params })}
      generation={props.page}
      onPainted={props.onPainted}
      onFailed={props.onFailed}
    />
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 } })
