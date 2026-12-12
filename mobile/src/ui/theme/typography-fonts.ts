import type { TextStyle } from 'react-native'

// Android: no fontFamily keeps the system font (Roboto); the generic family is its code font.
export const sansFontFamily: string | undefined = undefined
export const monoFontFamily = 'monospace'
// Roboto's medium and semibold.
export const mediumWeight: TextStyle['fontWeight'] = '500'
export const semiboldWeight: TextStyle['fontWeight'] = '600'
