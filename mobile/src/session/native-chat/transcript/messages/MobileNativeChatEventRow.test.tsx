import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileNativeChatEventRow } from './MobileNativeChatEventRow'

vi.mock('./MobileNativeChatEventSheet', () => ({
  // Like the drawer, its content draws only while it shows.
  MobileNativeChatEventSheet: ({ visible, children }: { visible: boolean; children: unknown }) =>
    visible ? children : null
}))
vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronRight: 'ChevronRight',
  MessageCircleQuestion: 'MessageCircleQuestion',
  X: 'X'
}))
vi.mock('../../../../agents/presentation/AgentStateDot', () => ({ WorkingRing: 'WorkingRing' }))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback,
  useMobileUiLocale: () => 'en'
}))

let renderer: ReactTestRenderer | null = null
afterEach(() => act(() => renderer?.unmount()))

const row = (fontScale: number) => {
  act(() => {
    renderer = create(
      <MobileNativeChatEventRow
        icon={null}
        label="Scheduled · Nightly check"
        preview="Nightly check"
        fontScale={fontScale}
      >
        Scheduled
      </MobileNativeChatEventRow>
    )
  })
  return renderer!
}
const shown = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON()).includes('"Nightly check"')

it('shows the preview beside the words at normal text', () => {
  expect(shown(row(1))).toBe(true)
})

it('large text hides the preview until the row opens', () => {
  const tree = row(1.5)
  expect(shown(tree)).toBe(false)
  act(() => tree.root.findByProps({ accessibilityRole: 'button' }).props.onPress())
  expect(shown(tree)).toBe(true)
})

it('renders a green check badge for passed and a red X badge for failed', () => {
  act(() => {
    renderer = create(
      <MobileNativeChatEventRow icon={null} badge="passed" label="CI green on orca#3" fontScale={1}>
        CI green on orca#3
      </MobileNativeChatEventRow>
    )
  })
  const passed = renderer!.root.findByProps({ testID: 'event-badge-passed' })
  expect(passed.findAll((node) => String(node.type) === 'Check')).toHaveLength(1)

  act(() => {
    renderer!.update(
      <MobileNativeChatEventRow
        icon={null}
        badge="failed"
        label="CI failing on orca#3"
        fontScale={1}
      >
        CI failing on orca#3
      </MobileNativeChatEventRow>
    )
  })
  const failed = renderer!.root.findByProps({ testID: 'event-badge-failed' })
  expect(failed.findAll((node) => String(node.type) === 'X')).toHaveLength(1)
})
