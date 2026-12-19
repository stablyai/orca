import { useContext, useLayoutEffect, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { MobileNativeChatRowOverlaysContext } from '../transcript/message-actions/mobile-native-chat-row-overlays'

/** Hides the composer and reports it, so Select text never quotes into a draft the user can't see. */
export function MobileNativeChatComposerSlot({
  hidden,
  children
}: {
  hidden: boolean
  children: ReactNode
}): React.JSX.Element {
  const { reportComposerPresent } = useContext(MobileNativeChatRowOverlaysContext)
  useLayoutEffect(() => {
    reportComposerPresent?.(!hidden)
    return () => reportComposerPresent?.(false)
  }, [reportComposerPresent, hidden])
  return <View style={hidden ? styles.hidden : undefined}>{children}</View>
}

const styles = StyleSheet.create({ hidden: { display: 'none' } })
