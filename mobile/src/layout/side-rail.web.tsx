import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { usePageGeometry } from './reserved-regions.web'
import { createSideRailStore, SideRailOutlet, type SideRailStore } from './side-rail-outlet'
import type { SideRailStrip } from './side-rail-strip'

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
      {children}
      <SideRailOutlet store={store} strip={strip} />
    </SideRailStoreContext.Provider>
  )
}

export function useSideRailDirectionPadAvailable(): boolean {
  return usePageGeometry().directionPadAvailable === true
}

/** Draws `node` in the side strip while this screen is mounted; null draws nothing. */
export function useSideRailContent(node: ReactNode | null): void {
  const store = useContext(SideRailStoreContext)
  const owner = useMemo(() => Symbol('side-rail-owner'), [])
  useEffect(() => {
    if (store === null || node === null) {
      return
    }
    store.show(owner, node)
    return () => store.hide(owner)
  }, [store, owner, node])
}

/** `useSideRailContent` for what a screen draws only sometimes. */
export function SideRail({ children }: { children: ReactNode }): null {
  useSideRailContent(children)
  return null
}
