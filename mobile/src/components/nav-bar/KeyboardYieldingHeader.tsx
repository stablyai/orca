import { useState, type ReactNode, type RefObject } from 'react'
import { StyleSheet, useWindowDimensions, View, type HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useOwnKeyboardOcclusion } from '../../platform/keyboard/own-keyboard'
import { hostOs } from '../../platform/host-os'

/** A chat's box with its buttons, or a terminal's keys over its last lines. */
const LEAST_ROOM = 100

/** Folds a screen's header away while a phone on its side has no room between it and the keyboard for what is typed. */
export function KeyboardYieldingHeader({
  column,
  keeps = 0,
  margin = 0,
  children
}: {
  /** What is under the header, with the field that is typed into. */
  column: RefObject<HostInstance | null>
  /** Height that stays, such as the header's own room under the status bar. */
  keeps?: number
  /** Beside it, where what is under it keeps one too. */
  margin?: number
  children: ReactNode
}): React.JSX.Element {
  const { height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  /** Without what it keeps, which a turn of the phone changes. */
  const [header, setHeader] = useState(0)
  const keyboard = useOwnKeyboardOcclusion(column)
  // Android's keyboard is measured from over the navigation bar.
  const below = hostOs() === 'android' ? insets.bottom : 0
  const folded = keyboard > 0 && height - insets.top - header - keyboard - below < LEAST_ROOM
  return (
    <View
      style={[
        margin > 0 && { paddingHorizontal: margin },
        folded && [styles.folded, { height: keeps }]
      ]}
      aria-hidden={folded}
      onLayout={(event) => {
        // The folded box can be told of once the header is back.
        const next = event.nativeEvent.layout.height - keeps
        if (next > 1) {
          setHeader(next)
        }
      }}
    >
      {children}
    </View>
  )
}

const styles = StyleSheet.create({
  folded: { overflow: 'hidden' }
})
