// The React Native primitives that take className. Only design-system code imports these; plain
// react-native components ignore className (NativeWind runs without its global polyfill).
export {
  ActivityIndicator,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View
} from 'react-native-css/components'
export { styled } from 'react-native-css'

type ClassValue = string | false | null | undefined

// Joins class names; conditional parts pass false/null/undefined.
export function cn(...parts: readonly ClassValue[]): string {
  let out = ''
  for (const part of parts) {
    if (part) {
      out = out === '' ? part : `${out} ${part}`
    }
  }
  return out
}
