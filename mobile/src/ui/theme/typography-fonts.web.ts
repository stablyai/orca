import type { TextStyle } from 'react-native'
import { hostOs } from '../../platform/host-os'

// WebKit's system-ui carries UIKit's metrics; "SF Pro" and -apple-system draw a narrower cut in Chromium.
export const sansFontFamily: string | undefined = 'system-ui, sans-serif'
export const monoFontFamily = 'Menlo, monospace'

// Apple's system-ui is SF Pro, whose weight axis takes 510 and 590 as written; Roboto in Android's WebView
// only has hundreds, and CSS would round those up to a heavier face.
const os = hostOs()
const appleSystemFont = os === 'ios' || os === 'macos'
export const mediumWeight = appleSystemFont ? axisWeight(510) : '500'
export const semiboldWeight = appleSystemFont ? axisWeight(590) : '600'

function axisWeight(weight: number): TextStyle['fontWeight'] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes a unitless fontWeight to CSS as written; RN's type only lists hundreds.
  return weight as unknown as TextStyle['fontWeight']
}
