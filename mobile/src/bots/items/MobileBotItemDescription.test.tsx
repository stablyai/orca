import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileBotItemDescription } from './MobileBotItemDescription'

let fontScale = 1

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale })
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
  fontScale = 1
})

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function styleOf(node: ReactTestInstance): Record<string, unknown> {
  const style = node.props.style
  const resolved = typeof style === 'function' ? style({ pressed: false }) : style
  return Object.assign({}, ...[resolved].flat(Infinity).filter(Boolean))
}

// measuredHeight is the Markdown's height as onLayout reports it; at 21pt per line it clamps at 6+ lines.
function renderDescription(
  text: string,
  measuredHeight: number,
  textScale?: number
): ReactTestInstance {
  act(() => {
    tree = create(createElement(MobileBotItemDescription, { text, textScale }))
  })
  const measured = tree!.root.find((node) => isHost(node, 'View') && node.props.onLayout)
  act(() => measured.props.onLayout({ nativeEvent: { layout: { height: measuredHeight } } }))
  return tree!.root
}

it('gives Show more a 44pt row in the flow, overlapping nothing', () => {
  const root = renderDescription('A long description.', 126)
  const row = root.find((node) => isHost(node, 'Pressable'))
  expect(Number(styleOf(row).minHeight)).toBeGreaterThanOrEqual(44)
  // A negative margin or a hitSlop would reach over the text above or the card below.
  for (const node of root.findAll((n) => typeof n.type === 'string')) {
    expect(node.props.hitSlop).toBeUndefined()
    for (const [key, value] of Object.entries(styleOf(node))) {
      if (key.startsWith('margin')) {
        expect(value, `${String(node.type)} ${key}`).toBeGreaterThanOrEqual(0)
      }
    }
  }
})

it('says whether the description is expanded', () => {
  const root = renderDescription('A long description.', 126)
  const row = () => root.find((node) => isHost(node, 'Pressable'))
  const expanded = () => [row().props.accessibilityState, row().props['aria-expanded']]
  expect(expanded()).toEqual([{ expanded: false }, false])
  act(() => row().props.onPress())
  expect(expanded()).toEqual([{ expanded: true }, true])
})

it('shows no Show more when the description fits in three lines', () => {
  const root = renderDescription('Short.', 63)
  expect(root.findAll((node) => isHost(node, 'Pressable'))).toHaveLength(0)
})

it('shows 4 and 5 lines whole and collapses 6 lines at the 21pt markdown line height', () => {
  expect(
    renderDescription('Four lines.', 4 * 21).findAll((n) => isHost(n, 'Pressable'))
  ).toHaveLength(0)
  expect(
    renderDescription('Five lines.', 5 * 21).findAll((n) => isHost(n, 'Pressable'))
  ).toHaveLength(0)
  const sixLines = renderDescription('Six lines.', 6 * 21)
  expect(sixLines.findAll((n) => isHost(n, 'Pressable'))).toHaveLength(1)
  const clamp = sixLines.find((n) => isHost(n, 'View') && styleOf(n).overflow === 'hidden')
  expect(styleOf(clamp).maxHeight).toBe(3 * 21)
})

it('scales the clamp height and hidden threshold with user text scale', () => {
  fontScale = 1.5
  const lineHeight = 21 * 1.5
  expect(
    renderDescription('Five scaled lines.', 5 * lineHeight).findAll((n) => isHost(n, 'Pressable'))
  ).toHaveLength(0)
  const sixScaled = renderDescription('Six scaled lines.', 6 * lineHeight)
  expect(sixScaled.findAll((n) => isHost(n, 'Pressable'))).toHaveLength(1)
  const clamp = sixScaled.find((n) => isHost(n, 'View') && styleOf(n).overflow === 'hidden')
  expect(styleOf(clamp).maxHeight).toBe(3 * lineHeight)
})
