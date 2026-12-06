import * as ReactNative from 'react-native'

// Node stand-in for react-native-css's per-component modules: the plain react-native component (a
// test's own react-native mock when it has one). className styling only exists on device and page.
function plain(name: string): unknown {
  try {
    return (ReactNative as Record<string, unknown>)[name]
  } catch {
    // A test's react-native mock may not define every component.
    return undefined
  }
}

export const ActivityIndicator = plain('ActivityIndicator')
export const Image = plain('Image')
export const KeyboardAvoidingView = plain('KeyboardAvoidingView')
export const Pressable = plain('Pressable')
export const ScrollView = plain('ScrollView')
export const Text = plain('Text')
export const TextInput = plain('TextInput')
export const View = plain('View')
