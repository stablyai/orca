import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import { useWindowDimensions } from 'react-native'
import { usePathname, useRouter, type Href } from 'expo-router'
import { ListFoldContext, MakeRoomContext, TakeRoomContext } from '../layout/list-fold'
import { PanesFrame } from '../layout/PanesFrame.web'
import { getResponsiveLayoutMetrics } from '../layout/responsive-layout-metrics'
import {
  BesideListContext,
  setOpensBeside,
  showBeside,
  shownBeside,
  touchBeside,
  useHrefBeside
} from '../navigation/open-beside.web'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { MobileHomeScreen } from './MobileHomeScreen'

/**
 * An iPhone Duo's Home. Opened, its list stands beside the screen it opened; closed, one of them shows
 * at a time. Both stay mounted across a fold, so neither loses its place.
 */
export function HomePanes({ children }: { children: ReactNode }) {
  const { width, height } = useWindowDimensions()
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
    <PanesFrame
      wide={wide}
      atList={atHome}
      folded={folded}
      onUseScreen={touchBeside}
      list={
        <ListFoldContext value={fold}>
          <MobileHomeScreen />
        </ListFoldContext>
      }
    >
      <BesideListContext value="/">
        <MakeRoomContext value={makeRoom}>
          <BesideFault at={pathname} onFault={onFault}>
            <TakeRoomContext value={wide ? setFolded : null}>{children}</TakeRoomContext>
          </BesideFault>
        </MakeRoomContext>
      </BesideListContext>
    </PanesFrame>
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
