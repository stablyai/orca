import { createContext, useContext, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { RouteBackActiveContext } from '../../navigation/route-shown'

const TabBarHeightContext = createContext(0)

/** How much of the screen's bottom a floating tab bar covers, as the keyboard then does; 0 without one. */
export const useBottomBarSpace = (): number => useContext(TabBarHeightContext)

/** What a tab bar of `height` floats over. */
export function AboveTabBar({
  height,
  focused,
  children
}: {
  height: number
  /** False under another screen, which Back then belongs to. */
  focused: boolean
  children: ReactNode
}) {
  const active = useContext(RouteBackActiveContext) && focused
  return (
    <RouteBackActiveContext value={active}>
      <TabBarHeightContext value={height}>
        <View style={styles.fill}>{children}</View>
      </TabBarHeightContext>
    </RouteBackActiveContext>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 } })
