import * as ReactNative from 'react-native'

// Node stand-in for react-native-css's per-component modules: the plain react-native component (a
// test's own react-native mock when it has one). className styling only exists on device and page.
function plain<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch {
    // A test's react-native mock may not define every component.
    return undefined
  }
}

export const ActivityIndicator = plain(() => ReactNative.ActivityIndicator)
export const Image = plain(() => ReactNative.Image)
export const KeyboardAvoidingView = plain(() => ReactNative.KeyboardAvoidingView)
export const Pressable = plain(() => ReactNative.Pressable)
export const ScrollView = plain(() => ReactNative.ScrollView)
export const Text = plain(() => ReactNative.Text)
export const TextInput = plain(() => ReactNative.TextInput)
export const View = plain(() => ReactNative.View)
