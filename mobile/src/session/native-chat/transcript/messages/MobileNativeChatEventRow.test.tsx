import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileNativeChatEventRow } from './MobileNativeChatEventRow'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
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
