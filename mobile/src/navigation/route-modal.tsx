import { useState } from 'react'
import { Modal, Platform, useWindowDimensions, View, type ModalProps } from 'react-native'

export type RouteModalProps = ModalProps & {
  /** False on a page lets a field outside take the focus while the Modal is still leaving. */
  trapsFocus?: boolean
}

const FILL = { flex: 1 } as const

/** Android first lays a Modal out without the system bars' height, and only once its window is up over the
 *  whole screen; what stands at its bottom would show that much too high until then. */
function WholeScreenFromTheStart({ children }: Pick<ModalProps, 'children'>) {
  const { height } = useWindowDimensions()
  const [up, setUp] = useState(false)
  return (
    <View
      style={FILL}
      onLayout={(event) => {
        if (event.nativeEvent.layout.height >= Math.floor(height)) {
          setUp(true)
        }
      }}
    >
      <View style={up ? FILL : { height }}>{children}</View>
    </View>
  )
}

export function RouteModal({ children, trapsFocus: _trapsFocus, ...props }: RouteModalProps) {
  return (
    <Modal {...props}>
      {Platform.OS === 'android' ? (
        <WholeScreenFromTheStart>{children}</WholeScreenFromTheStart>
      ) : (
        children
      )}
    </Modal>
  )
}
