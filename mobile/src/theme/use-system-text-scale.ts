import { useWindowDimensions } from 'react-native'

/** How much larger than its style the system's text size draws every Text. */
export function useSystemTextScale(): number {
  const { fontScale } = useWindowDimensions()
  return fontScale > 0 ? fontScale : 1
}
