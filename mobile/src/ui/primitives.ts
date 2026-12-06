// The React Native primitives that take className. Only these style through className: NativeWind
// runs without its global polyfill, so a plain react-native View ignores it, and the types say so.
import type { ComponentPropsWithRef, ElementType, ReactNode } from 'react'
import type * as RN from 'react-native'
import * as Css from 'react-native-css/components'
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

export const View = withClassName<typeof RN.View>(Css.View)
export const Text = withClassName<typeof RN.Text>(Css.Text)
export const Pressable = withClassName<typeof RN.Pressable>(Css.Pressable)
export const Image = withClassName<typeof RN.Image>(Css.Image)
export const TextInput = withClassName<typeof RN.TextInput>(Css.TextInput)
export const ActivityIndicator = withClassName<typeof RN.ActivityIndicator>(Css.ActivityIndicator)
export const KeyboardAvoidingView = withClassName<typeof RN.KeyboardAvoidingView>(
  Css.KeyboardAvoidingView
)
export const ScrollView = withClassName<
  typeof RN.ScrollView,
  ClassNameProps & { contentContainerClassName?: string }
>(Css.ScrollView)

// A MotionView (native CSS transitions, real CSS on the page) that takes className.
export const MotionSurface = withClassName<typeof MotionView>(styled(MotionView))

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
