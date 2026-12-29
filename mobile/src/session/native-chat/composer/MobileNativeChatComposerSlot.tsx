import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { MobileNativeChatRowOverlaysContext } from '../transcript/message-actions/mobile-native-chat-row-overlays'

// A prompt card or an unreachable host hides the composer but keeps it mounted, so it can't send on its own.
export const MobileNativeChatComposerHiddenContext = createContext(false)

/** Hides the composer and reports it, so Select text never quotes into a draft the user can't see or edit. */
export function MobileNativeChatComposerSlot({
  hidden,
  readOnly,
  children
}: {
  hidden: boolean
  readOnly: boolean
  children: ReactNode
}): React.JSX.Element {
  const { reportComposerPresent } = useContext(MobileNativeChatRowOverlaysContext)
  const present = !hidden && !readOnly
  useLayoutEffect(() => {
    reportComposerPresent?.(present)
    return () => reportComposerPresent?.(false)
  }, [reportComposerPresent, present])
  return (
    <MobileNativeChatComposerHiddenContext.Provider value={hidden}>
      <View style={hidden ? styles.hidden : undefined}>{children}</View>
    </MobileNativeChatComposerHiddenContext.Provider>
  )
}

const styles = StyleSheet.create({ hidden: { display: 'none' } })
