import { useState } from 'react'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import type { MobileMarkdownImageAssetProps } from './MobileMarkdownImageAsset'

export function MobileMarkdownImageAsset({
  uri,
  label,
  width,
  onError
}: MobileMarkdownImageAssetProps) {
  const [loaded, setLoaded] = useState(false)
  const motion = useMotionState(
    { opacity: loaded ? 1 : 0 },
    { duration: MOTION_ROLES.contentSwap.crossfadeMs, curve: EASE_OUT }
  )
  return (
    <img
      ref={motion.ref}
      src={uri}
      alt={label}
      width={width}
      style={{ display: 'block', maxWidth: '100%', height: 'auto', opacity: loaded ? 1 : 0 }}
      onLoad={() => setLoaded(true)}
      onError={onError}
    />
  )
}
