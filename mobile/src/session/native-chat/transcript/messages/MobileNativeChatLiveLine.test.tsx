import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileNativeChatLiveLine } from './MobileNativeChatLiveLine'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import type { MobileNativeChatLiveLine as LiveLine } from '../turn-state/use-mobile-native-chat-turn-disclosure'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'android', select: (o: Record<string, unknown>) => o.android ?? o.default },
  useColorScheme: () => 'dark',
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../../../components/feedback/LoadingSpinner', () => ({
  LoadingSpinner: 'LoadingSpinner'
}))
vi.mock('../MobileNativeChatDivider', () => ({
  MobileNativeChatDivider: 'MobileNativeChatDivider'
}))
vi.mock('../message-content/MobileNativeChatReasoningRow', () => ({
  MobileNativeChatReasoningBody: 'MobileNativeChatReasoningBody'
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

const base: LiveLine = {
  thinking: false,
  stopping: false,
  activityText: null,
  retry: null,
  waitingFor: null,
  reasoning: null,
  awaitsAgent: true,
  reasoningExpanded: false,
  underTurnBar: true,
  hidden: false
}
const bot = { name: 'Sample Bot', avatar: { kind: 'image', uri: 'data:,' } } as const

function element(line: LiveLine, withBot: boolean) {
  const lineElement = createElement(MobileNativeChatLiveLine, {
    line,
    waitingOn: 'Sample Agent',
    onToggleReasoning: () => {},
    fontScale: 1
  })
  return withBot
    ? createElement(MobileNativeChatBotIdentityContext.Provider, { value: bot }, lineElement)
    : lineElement
}

function render(line: LiveLine, withBot = true): ReactTestInstance {
  act(() => {
    tree = create(element(line, withBot))
  })
  return tree!.root
}

type Style = Record<string, unknown> | false | null | undefined | Style[]
function flat(style: Style | ((state: { pressed: boolean }) => Style)): Record<string, unknown> {
  const resolved = typeof style === 'function' ? style({ pressed: false }) : style
  return Array.isArray(resolved)
    ? Object.assign({}, ...resolved.map(flat))
    : resolved
      ? { ...resolved }
      : {}
}

// The mock draws host components by name.
const all = (root: ReactTestInstance, name: string) => root.findAll((node) => node.type === name)

it('stays mounted and empty while hidden, its live region ready for the first step', () => {
  const root = render({ ...base, hidden: true })

  const region = all(root, 'Pressable')[0]!
  expect(region.props.accessibilityLiveRegion).toBe('polite')
  expect(region.props.accessibilityLabel).toBeUndefined()
  expect(flat(region.props.style)).toMatchObject({ height: 0, overflow: 'hidden' })
  expect(all(root, 'Text')).toHaveLength(0)
  expect(all(root, 'LoadingSpinner')).toHaveLength(0)
  expect(flat(all(root, 'View')[0]!.props.style).marginTop).toBeUndefined()

  // The same region fills, so TalkBack hears the step as a change, not a new view.
  act(() => tree!.update(element({ ...base, activityText: 'Reading 3 files' }, true)))
  expect(all(root, 'Pressable')[0]).toBe(region)
  expect(region.props.accessibilityLabel).toBe('Reading 3 files')
})

it('puts its text 10 pt under the turn line hairline, as under a finished turn line', () => {
  const root = render({ ...base, activityText: 'Reading 3 files' })

  // 10 - (32 pt line - 18 pt text) / 2: the line's own space above the text makes up the rest.
  expect(flat(all(root, 'View')[0]!.props.style)).toMatchObject({ marginTop: 3 })
  expect(all(root, 'Text').map((node) => node.props.children)).toEqual(['Reading 3 files'])
})

it('centres its spinner under the face in a bot chat, and starts it on the text edge without one', () => {
  const step = { ...base, activityText: 'Reading 3 files' }
  const glyph = (root: ReactTestInstance) =>
    flat(all(root, 'LoadingSpinner')[0]!.parent!.props.style)

  expect(glyph(render(step))).toMatchObject({ width: 24, alignItems: 'center' })
  act(() => tree?.unmount())
  expect(glyph(render(step, false))).toMatchObject({ width: 24, alignItems: 'flex-start' })
  act(() => tree?.unmount())
  // Away from the turn line, the glyph keeps the slot every other glyph line centres in.
  expect(glyph(render({ ...step, underTurnBar: false }, false))).toMatchObject({
    alignItems: 'center'
  })
})
