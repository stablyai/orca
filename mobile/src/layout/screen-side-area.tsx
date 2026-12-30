import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode
} from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSideRailStrip } from './side-rail'
import { SideSafeArea } from './side-safe-area'

const TakeWholeWindowContext = createContext<(() => () => void) | null>(null)

/**
 * One screen of a stack, clear of the side strips. Only a window with a rail strip insets its screens one by one,
 * so that a screen may take the strip as well; elsewhere the navigator is inset once around all of them.
 */
export function ScreenSideArea({ children }: { children: ReactNode }) {
  const strip = useSideRailStrip()
  // Two pages share a screen while one takes over from the other, so each lets go only of its own claim.
  const [claims, setClaims] = useState(0)
  const take = useCallback(() => {
    setClaims((count) => count + 1)
    return () => setClaims((count) => count - 1)
  }, [])
  return (
    <TakeWholeWindowContext.Provider value={take}>
      <SideSafeArea inset={strip !== null && claims === 0}>{children}</SideSafeArea>
    </TakeWholeWindowContext.Provider>
  )
}

/** Around the navigator: inset here unless its screens are inset one by one. */
export function NavigatorSideArea({ children }: { children: ReactNode }) {
  return <SideSafeArea inset={useSideRailStrip() === null}>{children}</SideSafeArea>
}

/** For `Stack`'s `screenLayout`. A screen holding a stack of its own leaves its screens to that one. */
export const screenSideAreaLayout = ({
  route,
  children
}: {
  route: { name: string }
  children: ReactNode
}): React.JSX.Element =>
  route.name === 'h' ? <>{children}</> : <ScreenSideArea>{children}</ScreenSideArea>

/** What `StackSideArea` takes from each side of the window, for a caller measuring outside it. */
export function useStackSideInsets(panel: boolean): { left: number; right: number } {
  const strip = useSideRailStrip()
  const { left, right } = useSafeAreaInsets()
  return strip !== null && panel ? { left, right } : { left: 0, right: 0 }
}

/** Around a stack that draws a panel of its own beside its screens: inset as one while `panel` is up. */
export function StackSideArea({ children, panel }: { children: ReactNode; panel: boolean }) {
  const strip = useSideRailStrip()
  return <SideSafeArea inset={strip !== null && panel}>{children}</SideSafeArea>
}

/** Lays this screen out over the whole window, side strips included, while `taken`. */
export function useWholeWindow(taken: boolean): void {
  const take = useContext(TakeWholeWindowContext)
  useLayoutEffect(() => (taken ? take?.() : undefined), [take, taken])
}
