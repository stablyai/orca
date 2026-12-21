// Tapping a commit may start the host's stopped WSL distro; a shell remount of the same page, or a
// reconnect's re-read, must not (E9).
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { noteUserOpen } from '../../query/user-open-intent'
import {
  commitFilesOpenKey,
  commitUrlOpenKey,
  MobileCommitDetailPage
} from './MobileCommitDetailPage'

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../components/nav-bar/NavBar', () => ({ NavBar: 'NavBar' }))
vi.mock('../../components/nav-bar/NavBarButton', () => ({ NavBarButton: 'NavBarButton' }))
vi.mock('../../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: 'PullDownMenu' }))
vi.mock('../../components/list/ListGroup', () => ({
  ListGroup: 'ListGroup',
  ListRow: 'ListRow',
  SectionHeader: 'SectionHeader'
}))
vi.mock('./MobileCommitListRows', () => ({ CommitLineStat: 'CommitLineStat' }))
vi.mock('../changes/MobileSourceControlFileRows', () => ({ GitFileRow: 'GitFileRow' }))
vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: (build: unknown) => build,
  useThemedStyles: () => new Proxy({}, { get: () => ({}) })
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => new Proxy({}, { get: () => '#000' })
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => translate,
  useMobileUiLocale: () => 'en'
}))
vi.mock('../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: async () => {} })
}))
vi.mock('../../platform/external-links/external-link', () => ({ openExternalLink: () => {} }))

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

it('wakes the distro for the tap that opened the commit, not a remount or a reconnect', async () => {
  const client = createFakeRpcClient()
  const worktreeId = 'repo-1::/src/app'
  const sha = 'a'.repeat(40)
  const page = (connState: ConnectionState) =>
    createElement(MobileCommitDetailPage, {
      client,
      connState,
      worktreeId,
      commit: { id: sha, parentIds: [] },
      bottomInset: 0,
      onBack: () => {}
    })
  const wakes = (method: string) =>
    client.requests
      .filter((request) => request.method === method)
      .map((request) => {
        const params = request.args[1]
        return typeof params === 'object' && params !== null && 'wakeWslDistro' in params
      })

  noteUserOpen(commitFilesOpenKey(worktreeId, sha))
  noteUserOpen(commitUrlOpenKey(worktreeId, sha))
  await act(async () => {
    renderer = create(page('connected'))
  })
  await act(async () => renderer!.unmount())
  await act(async () => {
    renderer = create(page('connected'))
  })
  await act(async () => renderer!.update(page('disconnected')))
  await act(async () => renderer!.update(page('connected')))

  expect(wakes('git.commitCompare')).toEqual([true, false, false])
  expect(wakes('git.remoteCommitUrl')).toEqual([true, false, false])
})

it('a files Retry cut short by a disconnect leaves the reconnect read passive', async () => {
  const client = createFakeRpcClient()
  const worktreeId = 'repo-1::/src/app'
  const sha = 'c'.repeat(40)
  const page = (connState: ConnectionState) =>
    createElement(MobileCommitDetailPage, {
      client,
      connState,
      worktreeId,
      commit: { id: sha, parentIds: [] },
      bottomInset: 0,
      onBack: () => {}
    })
  const compareReads = () =>
    client.requests.filter((request) => request.method === 'git.commitCompare')

  await act(async () => {
    renderer = create(page('connected'))
  })
  await act(async () => compareReads()[0].reject(new Error('stopped')))
  await act(async () => {
    renderer!.root.findByProps({ accessibilityLabel: 'Retry commit files' }).props.onPress()
    renderer!.update(page('disconnected'))
  })
  await act(async () => renderer!.update(page('connected')))

  expect(
    compareReads().map((request) => {
      const params = request.args[1]
      return typeof params === 'object' && params !== null && 'wakeWslDistro' in params
    })
  ).toEqual([false, false])
})
