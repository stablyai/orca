import type { Ref } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'

type BrowserFrameImageProps = {
  ref: Ref<HTMLImageElement>
  source: { uri: string }
  resizeMode: 'contain' | 'stretch'
  style: StyleProp<ViewStyle>
}

export function BrowserFrameImage({ ref, source, resizeMode, style }: BrowserFrameImageProps) {
  return (
    <View style={style}>
      <img
        ref={ref}
        src={source.uri}
        alt=""
        draggable={false}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          objectFit: resizeMode === 'stretch' ? 'fill' : 'contain'
        }}
      />
    </View>
  )
}
