import { Platform, type TextStyle } from 'react-native'

// A mouse or touch press on the page moves focus before the click lands; buttons beside an input keep it there.
export const KEEP_INPUT_FOCUS_PROPS = {
  onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault()
}

// The page ignores selectionColor, so the caret takes it through CSS.
export function webCaretStyle(color: string): TextStyle | null {
  return Platform.OS === 'web'
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes caretColor to CSS; RN's type omits it.
      ({ caretColor: color } as TextStyle)
    : null
}

// UITextField ends a long value in an ellipsis; the page's input does the same through CSS.
export const webEllipsisStyle: TextStyle | null =
  Platform.OS === 'web'
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes textOverflow to CSS; RN's type omits it.
      ({ textOverflow: 'ellipsis' } as TextStyle)
    : null

// react-native-web marks a disabled input `disabled`, which iOS WebKit fades past Paper's faint text.
export function webDisabledInputStyle(color: string): TextStyle | null {
  return Platform.OS === 'web'
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes WebkitTextFillColor to CSS; RN's type omits it.
      ({ WebkitTextFillColor: color, opacity: 1 } as TextStyle)
    : null
}
