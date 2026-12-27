import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

type FlatStyle = Record<string, unknown>

function flattenStyle(style: unknown): FlatStyle {
  if (!style) {
    return {}
  }
  if (Array.isArray(style)) {
    return style.reduce<FlatStyle>((acc, item) => Object.assign(acc, flattenStyle(item)), {})
  }
  if (typeof style === 'object') {
    return { ...(style as FlatStyle) }
  }
  return {}
}

vi.mock('react-native', () => ({
  Pressable: ({
    children,
    ...props
  }: {
    children: ReactNode | ((state: { pressed: boolean }) => ReactNode)
    [key: string]: unknown
  }) =>
    createElement(
      'Pressable',
      props,
      typeof children === 'function' ? children({ pressed: false }) : children
    ),
  StyleSheet: {
    create: (styles: unknown) => styles,
    flatten: flattenStyle,
    hairlineWidth: 1
  },
  Text: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) =>
    createElement('Text', props, children),
  View: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) =>
    createElement('View', props, children),
  Platform: { OS: 'android', select: (o: Record<string, unknown>) => o.android ?? o.default },
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({ remove: () => {} })
  }
}))

vi.mock('../components/motion/css-transition', () => ({
  MotionView: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) =>
    createElement('MotionView', props, children),
  cssTransition: () => ({})
}))

vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? _key
}))

vi.mock('../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => false
}))

vi.mock('../theme/use-mobile-color-scheme', () => ({
  useMobileColorScheme: () => 'light',
  useMobileColors: () => ({
    textPrimary: '#111111',
    textSecondary: '#555555',
    textMuted: '#888888',
    separator: '#dddddd',
    translucentFill: 'rgba(0,0,0,0.05)',
    bgPanel: '#f5f5f5'
  })
}))

vi.mock('./avatars/BotFace', () => ({
  BOT_LANE: 36
}))

vi.mock('./MobileBotPreviewMatches', () => ({
  BoldMatches: ({ text }: { text: string }) => createElement('BoldMatches', { text }, text)
}))

import { MobileBotRowView } from './MobileBotRowView'

function elementName(type: unknown): string {
  if (typeof type === 'string') {
    return type
  }
  if (typeof type === 'function') {
    const fn = type as { displayName?: string; name?: string }
    return fn.displayName || fn.name || 'Anonymous'
  }
  return String(type)
}

function findTitleText(renderer: ReactTestRenderer, title: string): ReactTestInstance {
  const matches = renderer.root.findAll(
    (node) => String(node.type) === 'Text' && node.children.includes(title)
  )
  expect(matches).toHaveLength(1)
  return matches[0]
}

function findTitleRow(renderer: ReactTestRenderer, title: string): ReactTestInstance {
  let cursor = findTitleText(renderer, title).parent
  while (cursor && String(cursor.type) !== 'View') {
    cursor = cursor.parent
  }
  expect(cursor).not.toBeNull()
  return cursor!
}

describe('MobileBotRowView titleRow layout (Android Yoga regression)', () => {
  const mounted: ReactTestRenderer[] = []

  afterEach(() => {
    while (mounted.length > 0) {
      const item = mounted.pop()
      act(() => {
        item?.unmount()
      })
    }
  })

  function renderRow(props: Partial<Parameters<typeof MobileBotRowView>[0]> & { title: string }) {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(MobileBotRowView, {
          avatar: createElement('Avatar'),
          unread: false,
          preview: 'Last message',
          age: '2m',
          onPress: vi.fn(),
          ...props
        })
      )
    })
    mounted.push(renderer)
    return renderer
  }

  it('prevents 0px title collapse when titleMark is set without titleTrailing', () => {
    const renderer = renderRow({
      title: 'Research bot',
      titleMark: createElement('WorkerBadge', { count: 3 })
    })
    const titleNode = findTitleText(renderer, 'Research bot')
    const titleStyle = flattenStyle(titleNode.props.style)
    expect(titleStyle.flex).toBeUndefined()
    expect(titleStyle.flexGrow).toBeUndefined()
    expect(titleStyle.flexShrink).toBe(1)
    expect(titleStyle.minWidth).toBe(0)

    const titleRow = findTitleRow(renderer, 'Research bot')
    const childTypes = titleRow.children.map((c) =>
      typeof c === 'string' ? c : elementName(c.type)
    )
    expect(childTypes).toEqual(['Text', 'WorkerBadge'])
  })

  it('renders title, titleMark, flex filler, and titleTrailing in order when both are set', () => {
    const renderer = renderRow({
      title: 'Release bot',
      titleMark: createElement('WorkerBadge', { count: 2 }),
      titleTrailing: createElement('SourceTag', { label: 'Team' })
    })
    const titleNode = findTitleText(renderer, 'Release bot')
    const titleStyle = flattenStyle(titleNode.props.style)
    expect(titleStyle.flex).toBeUndefined()
    expect(titleStyle.flexGrow).toBeUndefined()
    expect(titleStyle.flexShrink).toBe(1)
    expect(titleStyle.minWidth).toBe(0)

    const titleRow = findTitleRow(renderer, 'Release bot')
    const children = titleRow.children.filter((c): c is ReactTestInstance => typeof c !== 'string')
    expect(children.map((c) => elementName(c.type))).toEqual([
      'Text',
      'WorkerBadge',
      'View',
      'SourceTag'
    ])
    expect(flattenStyle(children[2].props.style)).toMatchObject({ flex: 1, minWidth: 0 })
  })

  it('keeps flex: 1 on title when titleMark is absent (with or without titleTrailing)', () => {
    const rendererPlain = renderRow({ title: 'Support bot' })
    expect(flattenStyle(findTitleText(rendererPlain, 'Support bot').props.style)).toMatchObject({
      flex: 1,
      minWidth: 0
    })

    const rendererTrailing = renderRow({
      title: 'Deploy bot',
      titleTrailing: createElement('SourceTag', { label: 'Pinned' })
    })
    expect(flattenStyle(findTitleText(rendererTrailing, 'Deploy bot').props.style)).toMatchObject({
      flex: 1,
      minWidth: 0
    })
    const titleRow = findTitleRow(rendererTrailing, 'Deploy bot')
    const children = titleRow.children.filter((c): c is ReactTestInstance => typeof c !== 'string')
    expect(children.map((c) => elementName(c.type))).toEqual(['Text', 'SourceTag'])
  })
})
