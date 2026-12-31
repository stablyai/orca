import { ArrivalFade, type ArrivalFadeProps } from './ArrivalFade'

const FILL = { flex: 1 } as const

/**
 * A View for what a wait gives way to: it fades in where a spinner was, or shows at once when the
 * answer beat the spinner. `fill` takes the whole of the space, as the waiting view did.
 */
export function LoadedContent({
  fill = false,
  style,
  ...view
}: Omit<ArrivalFadeProps, 'animate'> & { fill?: boolean }): React.JSX.Element {
  return <ArrivalFade animate="after-wait" style={[fill && FILL, style]} {...view} />
}
