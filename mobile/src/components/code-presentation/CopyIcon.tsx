import { Check, Copy } from 'lucide-react-native'
import { ControlSwap } from '../motion/ControlSwap'

/** Copy, easing over to a check while `copied`. */
export function CopyIcon({
  copied,
  copiedColor,
  ...glyph
}: {
  copied: boolean
  color: string
  copiedColor?: string
  size: number
  strokeWidth?: number
}): React.JSX.Element {
  return (
    <ControlSwap swapKey={copied ? 'copied' : 'copy'} icon>
      {copied ? <Check {...glyph} color={copiedColor ?? glyph.color} /> : <Copy {...glyph} />}
    </ControlSwap>
  )
}
