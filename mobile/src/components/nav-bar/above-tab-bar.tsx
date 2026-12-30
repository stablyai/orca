import { createContext, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

/** The height of a tab bar under this screen, which the keyboard covers too. */
export const TabBarHeightContext = createContext(0)

/** What a tab bar of `height` sits under. */
export function AboveTabBar({ height, children }: { height: number; children: ReactNode }) {
  return (
    <TabBarHeightContext value={height}>
      <View style={styles.fill}>{children}</View>
    </TabBarHeightContext>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 } })
