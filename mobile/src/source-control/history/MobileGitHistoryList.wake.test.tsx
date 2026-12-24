// Opening Commits may start the host's stopped WSL distro; a shell remount onto the same list, or a
// reconnect's re-read, must not (E9).
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { noteUserOpen } from '../../query/user-open-intent'
import { gitHistoryOpenKey } from './mobile-git-history'
import { MobileGitHistoryList } from './MobileGitHistoryList'

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  FlatList: 'FlatList',
  Pressable: 'Pressable',
  RefreshControl: 'RefreshControl',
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
vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileLoadErrorState: 'MobileLoadErrorState',
  MobileOfflineState: 'MobileOfflineState',
  MobileStateView: 'MobileStateView'
}))
vi.mock('../../components/nav-bar/NavBar', () => ({ NavBar: 'NavBar' }))
vi.mock('../../components/nav-bar/NavBarButton', () => ({ NavBarButton: 'NavBarButton' }))
vi.mock('../../components/list/ListGroup', () => ({ SectionHeader: 'SectionHeader' }))
vi.mock('../../components/sheets/SheetPrimaryButton', () => ({
  SheetPrimaryButton: 'SheetPrimaryButton'
}))
vi.mock('../panel/next-step-bar-frame', () => ({
  MobileNextStepButtonBar: 'MobileNextStepButtonBar'
}))
vi.mock('./MobileCommitListRows', () => ({
  BranchBaseRow: 'BranchBaseRow',
  renderCommitRow: () => null
}))
vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: (build: unknown) => build,
  useThemedStyles: () => new Proxy({}, { get: () => ({}) })
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => new Proxy({}, { get: () => '#000' }),
  useMobileColorScheme: () => 'light'
}))
vi.mock('../../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => translate }))
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useForceReconnect: () => () => {}
}))
vi.mock('../branches/mobile-branch-base-ref', () => ({
  resolveMobileBranchBaseRefs: async () => ({
    compareBaseRef: 'origin/main',
    missingReviewBaseFallback: null
  })
}))

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

const worktreeId = 'repo-1::/src/app'

function harness() {
  const client = createFakeRpcClient()
  const list = (connState: ConnectionState) =>
    createElement(MobileGitHistoryList, {
      client,
      connState,
      worktreeId,
      hostId: 'host-1',
      bottomInset: 0
    })
  const reads = () => client.requests.filter((request) => request.method === 'git.history')
  const wakes = () =>
    reads().map((request) => {
      const params = request.args[1]
      return typeof params === 'object' && params !== null && 'wakeWslDistro' in params
    })
  return { list, wakes, reads }
}

it('wakes the distro for the tap that opened Commits, not a remount or a reconnect', async () => {
  const { list, wakes } = harness()

  noteUserOpen(gitHistoryOpenKey(worktreeId))
  await act(async () => {
    renderer = create(list('connected'))
  })
  await act(async () => renderer!.unmount())
  await act(async () => {
    renderer = create(list('connected'))
  })
  await act(async () => renderer!.update(list('disconnected')))
  await act(async () => renderer!.update(list('connected')))

  expect(wakes()).toEqual([true, false, false])
})

it('ends an open whose list closed before it could read, so a later remount stays passive', async () => {
  const { list, wakes } = harness()
  noteUserOpen(gitHistoryOpenKey(worktreeId))
  await act(async () => {
    renderer = create(list('disconnected'))
  })
  await act(async () => renderer!.unmount())
  await act(async () => {
    renderer = create(list('connected'))
  })

  expect(wakes()).toEqual([false])
})

it('a Retry cut short by a disconnect leaves the reconnect read passive', async () => {
  const { list, wakes, reads } = harness()
  await act(async () => {
    renderer = create(list('connected'))
  })
  await act(async () => reads()[0].reject(new Error('stopped')))
  await act(async () => {
    renderer!.root.find((node) => String(node.type) === 'MobileLoadErrorState').props.onRetry()
    renderer!.update(list('disconnected'))
  })
  await act(async () => renderer!.update(list('connected')))

  expect(wakes()).toEqual([false, false])
})
