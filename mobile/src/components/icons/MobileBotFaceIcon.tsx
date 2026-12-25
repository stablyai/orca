import { forwardRef, type ComponentRef } from 'react'
import type { LucideProps } from 'lucide-react-native'
import Svg, { Path } from 'react-native-svg'
import { BOT_EYES_PATH, BOT_FACE_PATH } from '../../../../src/shared/bots/avatars/bot-face-glyph'

/** A bot's mark, for wherever a Lucide icon goes. A coding agent keeps Lucide's robot. */
export const MobileBotFaceIcon = forwardRef<
  ComponentRef<typeof Svg>,
  Omit<LucideProps, 'absoluteStrokeWidth'>
>(function MobileBotFaceIcon({ size = 24, color = 'currentColor', strokeWidth = 2, ...rest }, ref) {
  return (
    <Svg ref={ref} width={size} height={size} viewBox="0 0 24 24" {...rest}>
      <Path d={BOT_FACE_PATH} fill="none" stroke={color} strokeWidth={strokeWidth} />
      <Path d={BOT_EYES_PATH} fill={color} />
    </Svg>
  )
})
