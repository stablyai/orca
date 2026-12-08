import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileNativeChatTurnStatus } from './MobileNativeChatTurnStatus'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../../../components/feedback/LoadingSpinner', () => ({
  LoadingSpinner: 'LoadingSpinner'
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

// A fixed clock, so "Working for 42s" never depends on the wall clock.
const NOW = 1_800_000_000_000
let tree: ReactTestRenderer | null = null
beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  vi.useRealTimers()
})

// The mock draws host components by name.
const all = (root: ReactTestInstance, name: string) => root.findAll((node) => node.type === name)

function render(props: Parameters<typeof MobileNativeChatTurnStatus>[0]): ReactTestInstance {
  act(() => {
    tree = create(createElement(MobileNativeChatTurnStatus, props))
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

const text = (root: ReactTestInstance) => all(root, 'Text').map((node) => node.props.children)

// The row starts on the chat's one 16 pt text edge, 16 pt under the row before it (which pads 8).
const EDGE = { paddingHorizontal: 16, marginTop: 8 }

it("draws a running turn's hairline 10 pt under its 32 pt line while a step shows below", () => {
  const root = render({ startedAt: NOW - 42_000, spaced: true })

  expect(text(root)).toEqual(['Working for 42s'])
  expect(flat(all(root, 'View')[0]!.props.style)).toMatchObject({
    ...EDGE,
    minHeight: 32 + 10,
    paddingBottom: 10,
    borderBottomWidth: 1
  })
  expect(all(root, 'LoadingSpinner')).toHaveLength(0)
})

it('spins in place of a bare "Working…" line, with no hairline under it', () => {
  const root = render({ startedAt: NOW - 42_000, spaced: true, live: true })

  expect(text(root)).toEqual(['Working for 42s'])
  const row = flat(all(root, 'View')[0]!.props.style)
  expect(row).toMatchObject({ ...EDGE, minHeight: 32 })
  expect(row.borderBottomWidth).toBeUndefined()
  expect(row.paddingBottom).toBeUndefined()
  expect(all(root, 'LoadingSpinner')).toHaveLength(1)
})

it('reads "Worked for" once the turn ends, its hairline centred in the 20 pt gap under it', () => {
  const root = render({
    startedAt: null,
    workedSeconds: 72,
    spaced: true,
    onToggleExpanded: () => {}
  })

  expect(text(root)).toEqual(['Worked for 1m 12s'])
  const row = flat(all(root, 'Pressable')[0]!.props.style)
  // The 44 pt target hangs 6 pt past the line: 8 + 2 + 6 = 16 pt above it; 10 pt to the hairline, then
  // 18 - 6 - 10 = 2 + the next row's 8 under it.
  expect(row).toMatchObject({
    paddingHorizontal: 16,
    marginVertical: -6,
    marginTop: 2,
    paddingVertical: 6,
    paddingBottom: 18,
    // 6 + the 32 pt line + 18, so the line keeps its 32 pt.
    minHeight: 56
  })
  const views = all(root, 'View')
  expect(flat(views.at(-1)!.props.style)).toMatchObject({ position: 'absolute', bottom: 8 })
  expect(all(root, 'LoadingSpinner')).toHaveLength(0)
})

it("keeps a group room's turn line as it was", () => {
  const root = render({ startedAt: NOW - 42_000 })

  const row = flat(all(root, 'View')[0]!.props.style)
  expect(row).toMatchObject({ minHeight: 32, paddingHorizontal: 16, borderBottomWidth: 1 })
  expect(row.marginTop).toBeUndefined()
  expect(row.paddingBottom).toBeUndefined()
})
