import { View } from 'react-native'
import { isSvgDataUri, MobileSvgImage } from './MobileSvgImage'
import type { MobilePanZoomImage } from './MobilePanZoomImage'
import { MobileNativePanZoomImage } from './MobileNativePanZoomImage'

export function MobileImageViewerContent(props: Parameters<typeof MobilePanZoomImage>[0]) {
  const { insets } = props
  return isSvgDataUri(props.uri) ? (
    <View
      style={{
        flex: 1,
        paddingTop: insets?.top,
        paddingRight: insets?.right,
        paddingBottom: insets?.bottom,
        paddingLeft: insets?.left
      }}
    >
      <MobileSvgImage uri={props.uri} label={props.label} onError={props.onError} />
    </View>
  ) : (
    <MobileNativePanZoomImage {...props} />
  )
}
