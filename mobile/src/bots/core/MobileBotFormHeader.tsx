import type { ComponentProps } from 'react'
import { useWindowDimensions } from 'react-native'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useSystemTextScale } from '../../theme/use-system-text-scale'

/** Keep the title clear of translated text actions on narrow phones and at larger text sizes. */
export function MobileBotFormHeader(props: ComponentProps<typeof SheetHeader>) {
  const { width } = useWindowDimensions()
  const compact = width < 384 * useSystemTextScale()
  const needsRoom = props.leading || props.trailing || props.subtitle
  return <SheetHeader {...props} titleAboveActions={compact && Boolean(needsRoom)} />
}
