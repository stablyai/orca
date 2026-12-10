import type { TextStyle } from 'react-native'

// 'System' resolves to the same UIKit system font (SF Pro) as no family, and switches a nested span off Menlo.
export const sansFontFamily: string | undefined = 'System'
export const monoFontFamily = 'Menlo'
// UIFontWeightMedium and Semibold are SF Pro's 510 and 590, the weights Paper draws.
export const mediumWeight: TextStyle['fontWeight'] = '500'
export const semiboldWeight: TextStyle['fontWeight'] = '600'
