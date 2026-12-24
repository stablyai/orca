import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileNativeChatLiveLine } from './MobileNativeChatLiveLine'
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
vi.mock('./MobileNativeChatBreathing', () => ({
  MobileNativeChatBreathing: 'MobileNativeChatBreathing'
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
  hidden: false,
  waitingOnTasks: null
}

function element(line: LiveLine) {
  return createElement(MobileNativeChatLiveLine, {
    line,
    waitingOn: 'Sample Agent',
    onToggleReasoning: () => {},
    gapAbove: 0,
    fontScale: 1
  })
}

function render(line: LiveLine): ReactTestInstance {
  act(() => {
    tree = create(element(line))
  })
  return tree!.root
}

// The mock draws host components by name.
const all = (root: ReactTestInstance, name: string) => root.findAll((node) => node.type === name)

it('stays mounted and empty while hidden, its live region ready for the first step', () => {
  const root = render({ ...base, hidden: true })

  const region = all(root, 'Pressable')[0]!
  expect(region.props.accessibilityLiveRegion).toBe('polite')
  expect(region.props.accessibilityLabel).toBeUndefined()
  expect(all(root, 'Text')).toHaveLength(0)
  expect(all(root, 'LoadingSpinner')).toHaveLength(0)

  // The same region fills, so TalkBack hears the step as a change, not a new view.
  act(() => tree!.update(element({ ...base, activityText: 'Reading 3 files' })))
  expect(all(root, 'Pressable')[0]).toBe(region)
  expect(region.props.accessibilityLabel).toBe('Reading 3 files')
})

it('renders structured backgroundWait with a static Clock glyph and combined subagent/task label', () => {
  const root = render({
    ...base,
    awaitsAgent: false,
    activityText: 'Waiting on 2 subagents and 1 background task',
    backgroundWait: { backgroundTasks: 1, subagents: 2 }
  })

  expect(all(root, 'Clock')).toHaveLength(1)
  expect(all(root, 'MobileNativeChatBreathing')[0]?.props.active).toBe(false)
  expect(all(root, 'Text')[0]?.props.children).toBe('Waiting on 2 subagents and 1 background task')
})
