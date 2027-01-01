import { useState } from 'react'
import { Modal, Platform, useWindowDimensions, View, type ModalProps } from 'react-native'

export type RouteModalProps = ModalProps & {
  /** False on a page lets a field outside take the focus while the Modal is still leaving. */
  trapsFocus?: boolean
}

const FILL = { flex: 1 } as const

// Matches Info.plist; RN's iOS Modal otherwise defaults to portrait-only on iPhone (including iPhone Duo).
const IOS_MODAL_SUPPORTED_ORIENTATIONS = ['portrait', 'portrait-upside-down', 'landscape'] as const

type IosRouteModalFrame = {
  flex: 0
  width: number
  height: number
}

/** Resolve iOS Modal props so full-window modals start at live window bounds on Frame 0 instead of cached RCTScreenSize(). */
export function resolveIosRouteModalProps(args: {
  width: number
  height: number
  transparent?: ModalProps['transparent']
  presentationStyle?: ModalProps['presentationStyle']
  supportedOrientations?: ModalProps['supportedOrientations']
  style?: ModalProps['style']
}): {
  supportedOrientations: NonNullable<ModalProps['supportedOrientations']>
  style: ModalProps['style']
} {
  const { width, height, transparent, presentationStyle, supportedOrientations, style } = args
  const fillsWindow =
    transparent === true ||
    presentationStyle === undefined ||
    presentationStyle === 'fullScreen' ||
    presentationStyle === 'overFullScreen'
  const frame: IosRouteModalFrame | undefined =
    fillsWindow && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
      ? { flex: 0, width, height }
      : undefined
  return {
    supportedOrientations: supportedOrientations ?? IOS_MODAL_SUPPORTED_ORIENTATIONS,
    style: frame ? (style ? [style, frame] : frame) : style
  }
}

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

/** iOS Fabric seeds a Modal's Frame-0 shadow node from cached portrait RCTScreenSize() until
 *  viewDidLayoutSubviews updates it on the next frame, and defaults iPhone modals to portrait-only. */
function IosRouteModal({ children, ...props }: ModalProps) {
  const { width, height } = useWindowDimensions()
  const iosProps = resolveIosRouteModalProps({
    width,
    height,
    transparent: props.transparent,
    presentationStyle: props.presentationStyle,
    supportedOrientations: props.supportedOrientations,
    style: props.style
  })
  return (
    <Modal {...props} {...iosProps}>
      {children}
    </Modal>
  )
}

export function RouteModal({ children, trapsFocus: _trapsFocus, ...props }: RouteModalProps) {
  if (Platform.OS === 'ios') {
    return <IosRouteModal {...props}>{children}</IosRouteModal>
  }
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
