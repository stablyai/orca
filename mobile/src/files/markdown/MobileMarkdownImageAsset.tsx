import { useEffect, useState } from 'react'
import { Image, View } from 'react-native'
import { ImageFadeIn } from '../../components/motion/ImageFadeIn'
import { isSvgDataUri, MobileSvgImage } from '../media/presentation/MobileSvgImage'

export type MobileMarkdownImageAssetProps = {
  uri: string
  label: string
  width?: number
  availableWidth: number
  onError: () => void
}

export function MobileMarkdownImageAsset(props: MobileMarkdownImageAssetProps) {
  return isSvgDataUri(props.uri) ? (
    <MobileSvgImage {...props} />
  ) : (
    <MobileMarkdownRasterImage {...props} />
  )
}

function MobileMarkdownRasterImage({
  uri,
  label,
  width,
  availableWidth,
  onError
}: MobileMarkdownImageAssetProps) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  useEffect(() => {
    let live = true
    void Image.getSize(uri).then(
      (naturalSize) => {
        if (!live) {
          return
        }
        if (naturalSize.width <= 0 || naturalSize.height <= 0) {
          onError()
          return
        }
        setSize(naturalSize)
      },
      () => {
        if (live) {
          onError()
        }
      }
    )
    return () => {
      live = false
    }
  }, [uri, onError])

  const imageWidth = Math.min(width ?? size?.width ?? availableWidth, availableWidth)
  return (
    <View style={{ width: imageWidth }}>
      <ImageFadeIn
        uri={size ? uri : undefined}
        aspectRatio={size ? size.width / size.height : undefined}
        accessibilityLabel={label}
        onError={onError}
      />
    </View>
  )
}
