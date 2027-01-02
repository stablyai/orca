import { createContext, useContext, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { RouteBackActiveContext } from '../../navigation/route-shown'

/** The height of a tab bar under this screen, which the keyboard covers too. */
export const TabBarHeightContext = createContext(0)

/** What a tab bar of `height` sits under. */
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
