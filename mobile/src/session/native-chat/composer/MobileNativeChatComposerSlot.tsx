import { useContext, useLayoutEffect, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { MobileNativeChatRowOverlaysContext } from '../transcript/message-actions/mobile-native-chat-row-overlays'

/** Hides the composer and reports it, so Select text never quotes into a draft the user can't see or edit. */
export function MobileNativeChatComposerSlot({
  hidden,
  readOnly,
  dimmed,
  children
}: {
  hidden: boolean
  readOnly: boolean
  dimmed: boolean
  children: ReactNode
}): React.JSX.Element {
  const { reportComposerPresent } = useContext(MobileNativeChatRowOverlaysContext)
  const present = !hidden && !readOnly
  useLayoutEffect(() => {
    reportComposerPresent?.(present)
    return () => reportComposerPresent?.(false)
  }, [reportComposerPresent, present])
  return <View style={[hidden && styles.hidden, dimmed && styles.dimmed]}>{children}</View>
}

const styles = StyleSheet.create({ hidden: { display: 'none' }, dimmed: { opacity: 0.5 } })
