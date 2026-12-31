import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { RailTool } from '../components/nav-bar/NavBarButton'
import { SideRailButtonContext } from './side-rail-button-size'
import { sideRailLayout } from './side-rail-strip'
import { usePageGeometry } from './reserved-regions.web'
import { createSideRailStore, type SideRailSlot, type SideRailStore } from './side-rail-claims'
import { SideRailOutlet } from './side-rail-outlet'
import type { SideRailStrip } from './side-rail-strip'

const NO_STORE = (): (() => void) => () => {}
const SideRailStoreContext = createContext<SideRailStore | null>(null)

/** The strip under the iPhone Duo's status column, when the app lets this page draw there. */
export function useSideRailStrip(): SideRailStrip | null {
  return usePageGeometry().strip ?? null
}

/** Lets one screen of the page draw in the strip its other content is laid out clear of. */
export function SideRailProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createSideRailStore)
  const strip = useSideRailStrip()
  return (
    <SideRailStoreContext.Provider value={store}>
      <SideRailOutlet store={store} strip={strip} />
      {children}
    </SideRailStoreContext.Provider>
  )
}

export function useSideRailDirectionPadAvailable(): boolean {
  return usePageGeometry().directionPadAvailable === true
}

function useSideRailStore(): SideRailStore | null {
  return useContext(SideRailStoreContext)
}

/** Draws `node` in one slot of the side strip while this screen is mounted; null draws nothing. */
export function useSideRailContent(node: ReactNode | null, slot: SideRailSlot = 'keys'): void {
  const store = useSideRailStore()
  const [owner] = useState(() => Symbol('side-rail-owner'))
  useLayoutEffect(() => {
    if (node === null) {
      store?.hide(owner)
    } else {
      store?.show({ owner, slot, node })
    }
  }, [store, owner, slot, node])
  useLayoutEffect(() => () => store?.hide(owner), [store, owner])
}

/** Paints the whole strip in the screen's own colour while it is in front. */
export function useSideRailGround(color: string | null): void {
  const store = useSideRailStore()
  const [owner] = useState(() => Symbol('side-rail-ground'))
  useLayoutEffect(() => {
    if (color === null) {
      store?.hideGround(owner)
    } else {
      store?.showGround(owner, color)
    }
  }, [store, owner, color])
  useLayoutEffect(() => () => store?.hideGround(owner), [store, owner])
}

/**
 * Stands `children` in the strip while mounted. They stay part of the screen that draws them, so what
 * they read from it still reaches them.
 */
export function SideRail({ slot, children }: { slot: SideRailSlot; children: ReactNode }) {
  const store = useSideRailStore()
  const [owner] = useState(() => Symbol('side-rail-owner'))
  useLayoutEffect(() => {
    store?.show({ owner, slot, node: null })
    return () => store?.hide(owner)
  }, [store, owner, slot])
  const host = useSyncExternalStore(
    store?.subscribe ?? NO_STORE,
    () => store?.hostOf(owner) ?? null
  )
  const strip = useSideRailStrip()
  const button = useMemo(() => {
    const layout = strip && sideRailLayout(strip)
    return { size: layout?.buttonSize ?? 0, gap: layout?.buttonGap ?? 0 }
  }, [strip])
  return host
    ? createPortal(
        <SideRailButtonContext value={button}>
          {slot === 'tools' ? <RailTool>{children}</RailTool> : children}
        </SideRailButtonContext>,
        host
      )
    : null
}
