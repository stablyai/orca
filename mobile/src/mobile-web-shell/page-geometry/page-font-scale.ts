import { Platform, useWindowDimensions } from 'react-native'

/** The text size the page has to apply itself: iOS WebKit has none, Android's WebView already zooms text by it. */
export function usePageFontScale(): number {
  const { fontScale } = useWindowDimensions()
  return Platform.OS === 'ios' && fontScale > 0 ? fontScale : 1
}
