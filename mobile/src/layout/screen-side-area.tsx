import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { useSideRailStrip } from './side-rail'
import { SideSafeArea } from './side-safe-area'

const TakeWholeWindowContext = createContext<((taken: boolean) => void) | null>(null)

/**
 * One screen of a stack, clear of the side strips. Only a window with a rail strip insets its screens one by one,
 * so that a screen may take the strip as well; elsewhere the navigator is inset once around all of them.
 */
export function ScreenSideArea({ children }: { children: ReactNode }) {
  const strip = useSideRailStrip()
  const [taken, setTaken] = useState(false)
  return (
    <TakeWholeWindowContext.Provider value={setTaken}>
      <SideSafeArea inset={strip !== null && !taken}>{children}</SideSafeArea>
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

/** Around a stack that draws a panel of its own beside its screens: inset as one while `panel` is up. */
export function StackSideArea({ children, panel }: { children: ReactNode; panel: boolean }) {
  const strip = useSideRailStrip()
  return <SideSafeArea inset={strip !== null && panel}>{children}</SideSafeArea>
}

/** Lays this screen out over the whole window, side strips included, while `taken`. */
export function useWholeWindow(taken: boolean): void {
  const take = useContext(TakeWholeWindowContext)
  useLayoutEffect(() => {
    take?.(taken)
    return () => take?.(false)
  }, [take, taken])
}
