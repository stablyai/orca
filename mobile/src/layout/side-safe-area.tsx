import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { Platform, StyleSheet, View } from 'react-native'
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  useSafeAreaFrame,
  useSafeAreaInsets,
  type EdgeInsets
} from 'react-native-safe-area-context'

const WindowSafeAreaInsetsContext = createContext<EdgeInsets | null>(null)

// Inset side cutouts/navigation bars once, then expose the inset frame and insets so descendants neither inset twice nor size past it.
// `inset` false leaves both to whoever is inside, in the same tree, so changing it never remounts them.
export function SideSafeArea({ children, inset = true }: { children: ReactNode; inset?: boolean }) {
  const insets = useSafeAreaInsets()
  const frame = useSafeAreaFrame()
  const windowInsets = useContext(WindowSafeAreaInsetsContext)
  const left = inset ? insets.left : 0
  const right = inset ? insets.right : 0
  const areaInsets = useMemo(
    () => (inset ? { ...insets, left: 0, right: 0 } : insets),
    [inset, insets]
  )
  const areaFrame = useMemo(
    () => ({ ...frame, x: frame.x + left, width: Math.max(0, frame.width - left - right) }),
    [frame, left, right]
  )
  const area = (
    <WindowSafeAreaInsetsContext.Provider value={windowInsets ?? insets}>
      <SafeAreaFrameContext.Provider value={areaFrame}>
        <SafeAreaInsetsContext.Provider value={areaInsets}>
          {children}
        </SafeAreaInsetsContext.Provider>
      </SafeAreaFrameContext.Provider>
    </WindowSafeAreaInsetsContext.Provider>
  )
  // Margins, not padding: overflow clips to the padding box, and the clip keeps sliding screens out of the inset strips.
  // Native SafeAreaView measures its nearest native provider, so nest one inside this View; web reads the adjusted context.
  return (
    <View style={[styles.area, { marginLeft: left, marginRight: right }]}>
      {Platform.OS === 'web' ? area : <SafeAreaProvider>{area}</SafeAreaProvider>}
    </View>
  )
}

// Modals own a separate window outside SideSafeArea and need the original window insets.
export function useWindowSafeAreaInsets(): EdgeInsets {
  const insets = useSafeAreaInsets()
  return useContext(WindowSafeAreaInsetsContext) ?? insets
}

const styles = StyleSheet.create({
  area: { flex: 1, overflow: 'hidden' }
})
