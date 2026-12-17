import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileBotItemDescription } from './MobileBotItemDescription'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: 'Markdown'
}))
vi.mock('./MobileBotItemVisual', () => ({
  MobileBotItemCollapsedVisualPlaceholder: 'CollapsedVisual',
  MobileBotItemVisual: 'ExpandedVisual',
  useMobileBotItemDescriptionVisualSource: () => null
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

it('defers mounting visual frames until expanded even for a single-line directive', () => {
  const source = {
    client: {} as never,
    sessionId: 'chat-1',
    files: []
  }
  act(() => {
    tree = create(
      createElement(MobileBotItemDescription, {
        text: '::orca-visual{file="chart.html" title="Latency"}',
        visualSource: source
      })
    )
  })
  const measured = tree!.root.find((node) => isHost(node, 'View') && node.props.onLayout)
  act(() => measured.props.onLayout({ nativeEvent: { layout: { height: 20 } } }))

  const markdown = () => tree!.root.find((node) => isHost(node, 'Markdown'))
  expect(typeof markdown().props.renderVisual).toBe('function')
  const collapsedElement = markdown().props.renderVisual(
    { file: 'chart.html', title: 'Latency' },
    0
  )
  expect(collapsedElement.type).toBe('CollapsedVisual')
  expect(collapsedElement.props.label).toBe('Latency')

  const showMore = tree!.root.find((node) => isHost(node, 'Pressable'))
  expect(showMore.props.accessibilityState).toEqual({ expanded: false })

  act(() => collapsedElement.props.onExpand())
  const expandedElement = markdown().props.renderVisual({ file: 'chart.html', title: 'Latency' }, 0)
  expect(expandedElement.type).toBe('ExpandedVisual')
  expect(showMore.props.accessibilityState).toEqual({ expanded: true })
})
