import { useState } from 'react'
import { Image, StyleSheet, View, type ImageLoadEvent } from 'react-native'
import { useMotionState } from './page-motion'
import { MotionView } from './css-transition'
import { EASE_OUT } from './sheet-motion-values'
import { MOTION_ROLES } from './motion-roles'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

// The content half of contentSwap: what arrives cross-fades over what held its place.
const FADE = { duration: MOTION_ROLES.contentSwap.crossfadeMs, curve: EASE_OUT } as const
// Until an image reports its own shape, it holds a 16:9 box, so the text under it doesn't jump twice.
const RESERVED_ASPECT_RATIO = 16 / 9

/** An image that holds its place in a raised box while it loads, then fades in over it. */
export function ImageFadeIn({
  uri,
  aspectRatio,
  accessibilityLabel,
  skipFade = false,
  onLoad,
  onError
}: {
  /** Not known yet: the box alone. */
  uri?: string
  aspectRatio?: number
  accessibilityLabel?: string
  /** Already cached: show immediately without replaying the placeholder cross-fade. */
  skipFade?: boolean
  onLoad?: (event: ImageLoadEvent) => void
  onError?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const [loadedUri, setLoadedUri] = useState<string | null>(null)
  const loaded = uri !== undefined && (skipFade || loadedUri === uri)
  const placeholder = useMotionState({ opacity: loaded ? 0 : 1 }, FADE)
  const image = useMotionState({ opacity: loaded ? 1 : 0 }, FADE)
  return (
    <View style={{ width: '100%', aspectRatio: aspectRatio ?? RESERVED_ASPECT_RATIO }}>
      <MotionView
        ref={placeholder.ref}
        style={[StyleSheet.absoluteFill, styles.placeholder, placeholder.style]}
      />
      {uri ? (
        <MotionView ref={image.ref} style={[StyleSheet.absoluteFill, image.style]}>
          <Image
            source={{ uri }}
            accessibilityLabel={accessibilityLabel}
            resizeMode="contain"
            style={styles.image}
            onLoad={(event) => {
              setLoadedUri(uri)
              onLoad?.(event)
            }}
            onError={onError}
          />
        </MotionView>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  placeholder: { backgroundColor: colors.bgRaised },
  image: { width: '100%', height: '100%' }
}))
