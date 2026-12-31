import { Platform, type TextStyle } from 'react-native'

// The page draws a link's underline fine and set off the letters, clear of descenders; native has no offset.
export const LINK_UNDERLINE: TextStyle | null =
  Platform.OS === 'web'
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes these through as CSS; guarded by Platform.OS === 'web'.
      ({ textUnderlineOffset: '3px', textDecorationThickness: '1px' } as unknown as TextStyle)
    : null
