import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileBotItemDescription } from './MobileBotItemDescription'

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove: () => {} })
  },
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('react-native-css/components/ActivityIndicator', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ActivityIndicator: reactNative.ActivityIndicator ?? 'ActivityIndicator' }
})
vi.mock('react-native-css/components/Image', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Image: reactNative.Image ?? 'Image' }
})
vi.mock('react-native-css/components/KeyboardAvoidingView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { KeyboardAvoidingView: reactNative.KeyboardAvoidingView ?? 'KeyboardAvoidingView' }
})
vi.mock('react-native-css/components/Pressable', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Pressable: reactNative.Pressable ?? 'Pressable' }
})
vi.mock('react-native-css/components/ScrollView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ScrollView: reactNative.ScrollView ?? 'ScrollView' }
})
vi.mock('react-native-css/components/Text', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Text: reactNative.Text ?? 'Text' }
})
vi.mock('react-native-css/components/TextInput', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { TextInput: reactNative.TextInput ?? 'TextInput' }
})
vi.mock('react-native-css/components/View', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { View: reactNative.View ?? 'View' }
})
vi.mock('react-native-css', () => ({ styled: (component: unknown) => component }))
vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
vi.mock('../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: 'Markdown'
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
})

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function styleOf(node: ReactTestInstance): Record<string, unknown> {
  const style = node.props.style
  const resolved = typeof style === 'function' ? style({ pressed: false }) : style
  return Object.assign({}, ...[resolved].flat(Infinity).filter(Boolean))
}

function classesOf(node: ReactTestInstance): string[] {
  return typeof node.props.className === 'string' ? node.props.className.split(/\s+/) : []
}

// measuredHeight is the Markdown's height as onLayout reports it; over three 20pt lines, it clamps.
function renderDescription(text: string, measuredHeight: number): ReactTestInstance {
  act(() => {
    tree = create(createElement(MobileBotItemDescription, { text }))
  })
  const measured = tree!.root.find((node) => isHost(node, 'View') && node.props.onLayout)
  act(() => measured.props.onLayout({ nativeEvent: { layout: { height: measuredHeight } } }))
  return tree!.root
}

it('gives Show more a 44pt row in the flow, overlapping nothing', () => {
  const root = renderDescription('A long description.', 120)
  const row = root.find((node) => isHost(node, 'Pressable'))
  // min-h-11: 44 pt on Paper's 4 pt scale.
  expect(classesOf(row)).toContain('min-h-11')
  // A negative margin or a hitSlop would reach over the text above or the card below.
  for (const node of root.findAll((n) => typeof n.type === 'string')) {
    expect(node.props.hitSlop).toBeUndefined()
    for (const [key, value] of Object.entries(styleOf(node))) {
      if (key.startsWith('margin')) {
        expect(value, `${String(node.type)} ${key}`).toBeGreaterThanOrEqual(0)
      }
    }
    for (const name of classesOf(node)) {
      expect(name, String(node.type)).not.toMatch(/^-m[trblxyse]?-/)
    }
  }
})

it('says whether the description is expanded', () => {
  const root = renderDescription('A long description.', 120)
  const row = () => root.find((node) => isHost(node, 'Pressable'))
  const expanded = () => [row().props.accessibilityState, row().props['aria-expanded']]
  expect(expanded()).toEqual([{ expanded: false }, false])
  act(() => row().props.onPress())
  expect(expanded()).toEqual([{ expanded: true }, true])
})

it('shows no Show more when the description fits in three lines', () => {
  const root = renderDescription('Short.', 60)
  expect(root.findAll((node) => isHost(node, 'Pressable'))).toHaveLength(0)
})
