import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { useBoxWasBack } from '../../../components/bottom-drawer/second-tap-guard'
import { MobileNativeChatRowOverlaysContext } from '../transcript/message-actions/mobile-native-chat-row-overlays'

export const ComposerBackContext = createContext<() => boolean>(() => true)
/** Whether the composer is shown and editable, so text may be quoted into its draft. */
export const ComposerPresentContext = createContext(true)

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
  const wasBack = useBoxWasBack(hidden)
  return (
    <View style={[hidden && styles.hidden, dimmed && styles.dimmed]}>
      <ComposerPresentContext value={present}>
        <ComposerBackContext value={wasBack}>{children}</ComposerBackContext>
      </ComposerPresentContext>
    </View>
  )
}

const styles = StyleSheet.create({ hidden: { display: 'none' }, dimmed: { opacity: 0.5 } })
