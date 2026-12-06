import * as ReactNative from 'react-native'

// Node stand-in for react-native-reanimated, whose ESM build doesn't load under Node: animations
// land at once, shared values are plain boxes, and animated views are their React Native views.
// A test that needs timing control still vi.mocks it.

// A test's partial react-native mock may leave a component out; it stays undefined.
function pick<Name extends keyof typeof ReactNative>(
  name: Name
): (typeof ReactNative)[Name] | undefined {
  try {
    return ReactNative[name]
  } catch {
    return undefined
  }
}

export function createAnimatedComponent<Component>(component: Component): Component {
  return component
}

const Animated = {
  View: pick('View'),
  Text: pick('Text'),
  ScrollView: pick('ScrollView'),
  Image: pick('Image'),
  FlatList: pick('FlatList'),
  createAnimatedComponent
}
export default Animated

export type SharedValue<Value> = { value: Value }
export type DerivedValue<Value> = { readonly value: Value }
export type AnimatedRef<T> = { current: T | null }
export type CSSTransitionProperties = Record<string, unknown>

export function useSharedValue<Value>(initial: Value): SharedValue<Value> {
  return { value: initial }
}
export function useDerivedValue<Value>(compute: () => Value): DerivedValue<Value> {
  return { value: compute() }
}
export function useAnimatedStyle<Style>(compute: () => Style): Style {
  return compute()
}
export function useAnimatedRef<T>(): AnimatedRef<T> {
  return { current: null }
}
export function useAnimatedScrollHandler(): () => void {
  return () => {}
}
export function useAnimatedReaction(): void {}
export function useFrameCallback(): { setActive: (active: boolean) => void } {
  return { setActive: () => {} }
}

export function withTiming<Value>(
  to: Value,
  _config?: unknown,
  done?: (finished: boolean) => void
): Value {
  done?.(true)
  return to
}
export function withSpring<Value>(
  to: Value,
  _config?: unknown,
  done?: (finished: boolean) => void
): Value {
  done?.(true)
  return to
}
export function cancelAnimation(): void {}
export function runOnJS<Args extends unknown[], Result>(
  fn: (...args: Args) => Result
): (...args: Args) => Result {
  return fn
}
export function runOnUI<Args extends unknown[], Result>(
  fn: (...args: Args) => Result
): (...args: Args) => Result {
  return fn
}
export function scrollTo(): void {}
export function measure(): null {
  return null
}

export function interpolate(
  value: number,
  input: readonly number[],
  output: readonly number[]
): number {
  const [i0 = 0, i1 = 1] = input
  const [o0 = 0, o1 = 1] = output
  return i1 === i0 ? o0 : o0 + ((value - i0) * (o1 - o0)) / (i1 - i0)
}
export function interpolateColor(
  value: number,
  _input: readonly number[],
  output: readonly string[]
): string {
  return (value >= 1 ? output.at(-1) : output[0]) ?? ''
}
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): string {
  return `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`
}

export const Easing = {
  linear: (t: number) => t,
  bezier: () => (t: number) => t,
  out: (easing: (t: number) => number) => easing,
  in: (easing: (t: number) => number) => easing,
  inOut: (easing: (t: number) => number) => easing,
  ease: (t: number) => t,
  quad: (t: number) => t,
  cubic: (t: number) => t
}

export const ReduceMotion = { System: 'system', Always: 'always', Never: 'never' } as const

function layoutAnimation() {
  const builder = {
    duration: () => builder,
    delay: () => builder,
    easing: () => builder,
    springify: () => builder,
    withCallback: () => builder,
    reduceMotion: () => builder
  }
  return builder
}
export const FadeIn = layoutAnimation()
export const FadeOut = layoutAnimation()
export const LinearTransition = layoutAnimation()
