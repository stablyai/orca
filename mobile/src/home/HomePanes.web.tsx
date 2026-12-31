import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { usePathname, useRouter, type Href } from 'expo-router'
import { useSafeAreaFrame } from 'react-native-safe-area-context'
import { HostSidebarShownContext } from '../layout/host-sidebar-reveal'
import { ListFoldContext, MakeRoomContext, TakeRoomContext } from '../layout/list-fold'
import { OutsideNavRail } from '../layout/nav-rail-scope'
import { PaneWidthContext } from '../layout/pane-size'
import { getResponsiveLayoutMetrics } from '../layout/responsive-layout-metrics'
import {
  BesideHomeContext,
  setOpensBeside,
  showBeside,
  shownBeside,
  touchBeside,
  useHrefBeside
} from '../navigation/open-beside.web'
import { RouteShownContext } from '../navigation/route-shown'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { MobileHomeScreen } from './MobileHomeScreen'

const LIST_WIDTH = 320

/**
 * An iPhone Duo's Home. Opened, its list stands beside the screen it opened; closed, one of them shows
 * at a time. Both stay mounted across a fold, so neither loses its place.
 */
export function HomePanes({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const { width, height } = useWindowDimensions()
  // The window less its side strip.
  const room = useSafeAreaFrame().width
  const router = useRouter()
  const client = usePageBridgeClient()
  const pathname = usePathname()
  const href = useHrefBeside()
  const wide = getResponsiveLayoutMetrics(width, height).isWideLayout
  const atHome = !pathname.startsWith('/h/')
  const [chosenFold, setFolded] = useState(false)
  // A list that was folded for one screen is there again for the next.
  if (atHome && chosenFold) {
    setFolded(false)
  }
  const folded = wide && !atHome && chosenFold
  const fold = useMemo(
    () => (wide && !atHome ? { folded, toggle: () => setFolded((was) => !was) } : null),
    [wide, atHome, folded]
  )
  const makeRoom = useMemo(() => (wide && !folded ? () => setFolded(true) : null), [wide, folded])
  const open = useCallback(
    (href: Href) => {
      // One screen at a time: Back from any of them returns to the list.
      if (atHome) {
        router.push(href)
      } else {
        if (router.canDismiss()) {
          router.dismissAll()
        }
        router.replace(href)
      }
    },
    [atHome, router]
  )
  useLayoutEffect(() => {
    if (!wide) {
      return
    }
    setOpensBeside(open)
    return () => setOpensBeside(null)
  }, [wide, open])
  useEffect(() => {
    const beside = shownBeside()
    // Its row is lit only while the screen itself, or one opened from it, is up.
    if (beside && (atHome || !pathname.includes(beside.targetId))) {
      showBeside(null)
    }
  }, [atHome, pathname])
  // The computer's own page may still draw what broke here, so the app opens it over Home.
  const onFault = useCallback(
    (error: unknown) => {
      console.warn('[home-panes] a screen beside Home failed', { error })
      router.replace('/')
      client.notifyNavigate(href)
    },
    [client, href, router]
  )
  return (
    <View style={styles.row}>
      <View style={[wide ? styles.list : styles.fill, (wide ? folded : !atHome) && styles.hidden]}>
        <PaneWidthContext value={wide ? LIST_WIDTH : null}>
          <RouteShownContext value={wide || atHome}>
            <OutsideNavRail when={wide}>
              <ListFoldContext value={fold}>
                <MobileHomeScreen />
              </ListFoldContext>
            </OutsideNavRail>
          </RouteShownContext>
        </PaneWidthContext>
      </View>
      <View
        onTouchStart={touchBeside}
        onKeyDownCapture={touchBeside}
        style={[styles.fill, wide && !folded && styles.divided, !wide && atHome && styles.hidden]}
      >
        <PaneWidthContext value={wide ? room - (folded ? 0 : LIST_WIDTH) : null}>
          <BesideHomeContext value>
            <HostSidebarShownContext value={wide}>
              <TakeRoomContext value={wide ? setFolded : null}>
                <MakeRoomContext value={makeRoom}>
                  <BesideFault at={pathname} onFault={onFault}>
                    {children}
                  </BesideFault>
                </MakeRoomContext>
              </TakeRoomContext>
            </HostSidebarShownContext>
          </BesideHomeContext>
        </PaneWidthContext>
      </View>
    </View>
  )
}

type FaultProps = { at: string; onFault: (error: unknown) => void; children: ReactNode }

/** Keeps a screen that breaks to its own side; the next one opened starts clean. */
class BesideFault extends Component<FaultProps, { faultedAt: string | null }> {
  override state = { faultedAt: null }

  // The next time it is opened it may work, so only this visit stays empty.
  static getDerivedStateFromProps(props: FaultProps, state: { faultedAt: string | null }) {
    return state.faultedAt !== null && state.faultedAt !== props.at ? { faultedAt: null } : null
  }

  override componentDidCatch(error: unknown): void {
    this.setState({ faultedAt: this.props.at })
    this.props.onFault(error)
  }

  override render(): ReactNode {
    return this.state.faultedAt === this.props.at ? null : this.props.children
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: { flex: 1, flexDirection: 'row' },
  list: { width: LIST_WIDTH },
  fill: { flex: 1, minWidth: 0 },
  hidden: { display: 'none' },
  divided: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.separator }
}))
