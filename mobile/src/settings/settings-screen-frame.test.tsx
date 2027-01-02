import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { HostSidebarShownContext } from '../layout/host-sidebar-reveal'

// When a settings bar shows Back: beside the computer's list, with no route behind, the list is
// where Back would lead, unless Back closes something the screen opened in place.

const drawn = vi.hoisted((): { leading: unknown } => ({ leading: undefined }))

vi.mock('react-native', () => ({ ScrollView: () => null, Text: () => null, View: () => null }))
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: () => null,
  useSafeAreaInsets: () => ({ bottom: 0 })
}))
vi.mock('lucide-react-native', () => ({ ChevronLeft: () => null }))
vi.mock('expo-router', () => ({ useCanGoBack: () => false }))
vi.mock('../components/nav-bar/NavBar', () => ({
  NavBar: ({ leading }: { leading: unknown }) => ((drawn.leading = leading), null)
}))
vi.mock('../components/nav-bar/NavBarButton', async () => {
  const { createContext } = await import('react')
  return { NavBarButton: () => null, NavBarButtonOnSheetContext: createContext(false) }
})
vi.mock('../components/list/ListGroup', () => ({
  ListGroup: () => null,
  LIST_ROW_PADDING: 0,
  SectionHeader: () => null
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../theme/mobile-theme', () => ({ spacing: {} }))
vi.mock('../theme/themed-styles', () => ({
  themedStyleSheet: (sheet: unknown) => sheet,
  useThemedStyles: () => ({})
}))

async function backShown(props: { keepBack?: boolean }): Promise<boolean> {
  const { SettingsNavBar } = await import('./settings-screen-frame')
  drawn.leading = undefined
  await act(async () => {
    create(
      <HostSidebarShownContext value>
        <SettingsNavBar title="Plugins" onBack={() => {}} {...props} />
      </HostSidebarShownContext>
    )
  })
  return drawn.leading != null
}

it('leaves Back to the list beside the page when no route is behind it', async () => {
  expect(await backShown({})).toBe(false)
})

it('keeps Back that closes what the screen opened in place', async () => {
  expect(await backShown({ keepBack: true })).toBe(true)
})
