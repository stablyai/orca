// The React Native primitives that take className. Only these style through className: NativeWind
// runs without its global polyfill, so a plain react-native View ignores it, and the types say so.
import type { ComponentPropsWithRef, ElementType, ReactNode } from 'react'
import type * as RN from 'react-native'
import { ActivityIndicator as CssActivityIndicator } from 'react-native-css/components/ActivityIndicator'
import { Image as CssImage } from 'react-native-css/components/Image'
import { KeyboardAvoidingView as CssKeyboardAvoidingView } from 'react-native-css/components/KeyboardAvoidingView'
import { Pressable as CssPressable } from 'react-native-css/components/Pressable'
import { ScrollView as CssScrollView } from 'react-native-css/components/ScrollView'
import { Text as CssText } from 'react-native-css/components/Text'
import { TextInput as CssTextInput } from 'react-native-css/components/TextInput'
import { View as CssView } from 'react-native-css/components/View'
import { styled } from 'react-native-css'
import { MotionView } from '../components/motion/css-transition'

type ClassNameProps = { className?: string }

export type WithClassName<C extends ElementType, Extra = ClassNameProps> = (
  props: ComponentPropsWithRef<C> & Extra
) => ReactNode

function withClassName<C extends ElementType, Extra = ClassNameProps>(
  component: unknown
): WithClassName<C, Extra> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-css's wrappers map className (and the listed *ClassName props) to style; its own d.ts types them as the bare react-native component.
  return component as WithClassName<C, Extra>
}

// Per-component modules: the package index is CommonJS, which keeps the page from merging its chunk.
export const View: WithClassName<typeof RN.View> = withClassName(CssView)
export const Text: WithClassName<typeof RN.Text> = withClassName(CssText)
export const Pressable: WithClassName<typeof RN.Pressable> = withClassName(CssPressable)
export const Image: WithClassName<typeof RN.Image> = withClassName(CssImage)
export const TextInput: WithClassName<typeof RN.TextInput> = withClassName(CssTextInput)
export const ActivityIndicator: WithClassName<typeof RN.ActivityIndicator> =
  withClassName(CssActivityIndicator)
export const KeyboardAvoidingView: WithClassName<typeof RN.KeyboardAvoidingView> =
  withClassName(CssKeyboardAvoidingView)
export const ScrollView: WithClassName<
  typeof RN.ScrollView,
  ClassNameProps & { contentContainerClassName?: string }
> = withClassName(CssScrollView)

// A MotionView (native CSS transitions, real CSS on the page) that takes className.
export const MotionSurface: WithClassName<typeof MotionView> = withClassName(styled(MotionView))

export { styled }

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
