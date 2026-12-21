import type { ReactElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { translate } from '../i18n/mobile-i18n'

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => translate }))
vi.mock('../components/sheets/TextInputModal', () => ({ TextInputModal: 'TextInputModal' }))
vi.mock('../components/feedback/MobileStateView', () => ({
  MobileStateView: (props: { title: string; message: string }) => [props.title, props.message]
}))
vi.mock('../home/MobileHomeAppMoveBanner', () => ({ MobileHomeAppMoveBanner: () => null }))
vi.mock('../platform/haptics/haptics', () => ({
  triggerMediumImpact: () => {},
  triggerSelection: () => {}
}))

function shownText(element: ReactElement): string[] {
  let renderer!: ReturnType<typeof create>
  act(() => {
    renderer = create(element)
  })
  const found: string[] = []
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      found.push(node)
    } else if (Array.isArray(node)) {
      node.forEach(visit)
    } else if (node && typeof node === 'object' && 'children' in node) {
      visit(node.children)
    }
  }
  visit(renderer.toJSON())
  act(() => renderer.unmount())
  return found
}

beforeEach(() => {
  // A release build: the stand-in stays off even when its variable was set.
  vi.stubGlobal('__DEV__', false)
  vi.stubEnv('EXPO_PUBLIC_ORCA_ACCOUNT_STAND_IN', 'signed-in')
  vi.resetModules()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps the first screen as it was while phone sign-in is off', async () => {
  const { phoneAccount } = await import('./phone-account')
  expect(phoneAccount.getState()).toBeNull()
  const { MobileHomeEmptyState } = await import('../home/MobileHomeEmptyState')
  expect(
    shownText(
      <MobileHomeEmptyState
        contentMaxWidth={600}
        isWideLayout={false}
        onScanCode={() => {}}
        onPasteCode={() => {}}
      />
    )
  ).toEqual([
    'Connect your computer',
    'Open Orca on your computer, then Settings → Mobile.',
    'Scan code',
    'Paste code'
  ])
})
