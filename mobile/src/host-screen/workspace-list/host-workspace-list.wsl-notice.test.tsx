import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostScreenController } from '../use-host-screen-controller'
import type { Section } from '../../worktree/workspace-list/workspace-list-types'
import { HostWorkspaceList } from './host-workspace-list'

vi.mock('react-native', async () => {
  const { createElement } = await import('react')
  const host =
    (name: string) =>
    ({ children, ...props }: { children?: ReactNode }) =>
      createElement(name, props, children)
  return {
    AccessibilityInfo: { announceForAccessibility: () => {} },
    // The list draws its header element only, which is all this test reads.
    Animated: {
      SectionList: ({ ListHeaderComponent }: { ListHeaderComponent?: ReactNode }) =>
        createElement('SectionList', null, ListHeaderComponent)
    },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    RefreshControl: host('RefreshControl'),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: host('Text'),
    View: host('View')
  }
})
vi.mock('lucide-react-native', () => ({
  CircleAlert: 'CircleAlert',
  FolderTree: 'FolderTree',
  KeyRound: 'KeyRound',
  WifiOff: 'WifiOff'
}))
vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileStateView: (props: Record<string, unknown>) => createElement('MobileStateView', props),
  MobileNoMatchState: (props: Record<string, unknown>) => createElement('MobileNoMatchState', props)
}))
vi.mock('../../components/feedback/TransientToast', () => ({ TransientToast: () => null }))
vi.mock('../../components/host-connection/DesktopLinkPairingBanner', () => ({
  DesktopLinkPairingBanner: () => createElement('DesktopLinkPairingBanner')
}))
// Chats hidden: the desktop-link banner is due whenever the phone is connected.
vi.mock('../../components/host-connection/host-protocol-gates-context', () => ({
  useOptionalHostProtocolGates: () => ({ agentSessionsHidden: true })
}))
vi.mock('../../worktree/execution-hosts/desktop-wsl-host-notice', () => ({
  DesktopWslHostNoticeLine: (props: Record<string, unknown>) =>
    createElement('DesktopWslHostNoticeLine', props)
}))
vi.mock('../../bots/use-mobile-bots-list-parts', () => ({
  isBotsListRow: () => false,
  useMobileBotsListParts: () => ({
    header: () => null,
    footer: () => null,
    groupRow: () => null,
    sheets: null
  })
}))
vi.mock('../../worktree/row-presentation/WorktreeListRow', () => ({ WorktreeListRow: () => null }))
vi.mock('./host-section-header', () => ({ HostSectionHeader: () => null }))
vi.mock('./host-list-fold', () => ({
  FoldRow: ({ children }: { children?: ReactNode }) => children,
  useHostListFolds: ({ sections }: { sections: Section[] }) => ({
    sections,
    toggle: () => {},
    phaseOf: () => null
  })
}))
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({ useReduceMotion: () => false }))
vi.mock('../../query/host-mutation-drafts', () => ({ useHostMutationDrafts: () => new Map() }))
vi.mock('../workspace-actions/workspace-rename-sheet', () => ({
  workspaceRenameDraftKey: () => ''
}))
vi.mock('../catalog/host-repo-looks', () => ({ useRepoLookById: () => new Map() }))

const stoppedWslHost: MobileRelayHost = {
  hostId: 'runtime:env-wsl',
  label: 'Ubuntu (WSL)',
  health: 'connecting',
  relay: 'unavailable',
  stoppedOnDesktop: true,
  wsl: { distro: 'Ubuntu' }
}
function controllerWith(
  serverHosts: MobileRelayHost[],
  withRows: boolean,
  { search = '', connState = 'connected' }: { search?: string; connState?: string } = {}
): HostScreenController {
  // The list counts sections only; its rows draw through mocked components.
  const sections = withRows ? [{ key: 'all', title: 'All', data: [{}] }] : []
  const controller = {
    actions: {},
    activeWorktreeScroll: {},
    catalog: { refreshing: false, onRefresh: () => Promise.resolve() },
    collapsedGroups: new Set<string>(),
    connState,
    connectionVerdict: { kind: 'normal', label: 'Connected' },
    activeFilterCount: 0,
    displayWorktrees: [],
    embedded: false,
    hostId: 'host-1',
    insets: { top: 0, bottom: 0, left: 0, right: 0 },
    isReadOnly: false,
    isWideLayout: false,
    reconnect: null,
    router: { push: () => {} },
    sectionsResult: { rawSections: sections, sections, repoById: new Map() },
    setDismissedNotice: () => {},
    settings: { pendingViewChanges: { pending: [] }, clearFilters: () => {} },
    state: {
      serverWorkspaces: { hosts: serverHosts, worktrees: [] },
      hostName: 'Workstation',
      search,
      setSearch: () => {},
      actionError: '',
      serverNotice: null,
      setActionError: () => {},
      setServerNotice: () => {},
      showWorkspaceOptions: false,
      actionTarget: null,
      showNewWorktree: false,
      worktreesLoaded: true,
      catalogError: null,
      pinnedIds: new Set<string>(),
      view: { groupBy: 'none', worktreeCardProperties: [] }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list reads only these fields on the paths this test renders.
  return controller as unknown as HostScreenController
}

describe('HostWorkspaceList WSL host notice', () => {
  let renderer: ReactTestRenderer | null = null
  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  // The hosts the notice line is handed, or null when the screen draws none.
  function noticeHostIds(controller: HostScreenController): string[] | null {
    act(() => {
      renderer = create(createElement(HostWorkspaceList, { controller, bottomBarHeight: 0 }))
    })
    const line = renderer?.root.findAll((node) => String(node.type) === 'DesktopWslHostNoticeLine')
    if (!line?.length) {
      return null
    }
    const gaps: readonly { hostId: string }[] = line[0]?.props.gaps ?? []
    return gaps.map((gap) => gap.hostId)
  }

  it('hands the gaps to the notice under the title while the desktop has rows', () => {
    expect(noticeHostIds(controllerWith([stoppedWslHost], true))).toEqual(['runtime:env-wsl'])
  })

  it('hands the gaps to the notice on an empty desktop', () => {
    expect(noticeHostIds(controllerWith([stoppedWslHost], false))).toEqual(['runtime:env-wsl'])
  })

  it('hands the gaps to the notice when a search matches nothing', () => {
    expect(noticeHostIds(controllerWith([stoppedWslHost], false, { search: 'api' }))).toEqual([
      'runtime:env-wsl'
    ])
  })

  function drawsLinkBanner(controller: HostScreenController): boolean {
    act(() => {
      renderer = create(createElement(HostWorkspaceList, { controller, bottomBarHeight: 0 }))
    })
    return (
      (renderer?.root.findAll((node) => String(node.type) === 'DesktopLinkPairingBanner').length ??
        0) > 0
    )
  }

  it('draws the desktop-link banner only while the phone is connected', () => {
    expect(drawsLinkBanner(controllerWith([], true))).toBe(true)
    act(() => renderer?.unmount())
    expect(drawsLinkBanner(controllerWith([], true, { connState: 'reconnecting' }))).toBe(false)
  })

  it('draws no notice while the phone is offline', () => {
    expect(
      noticeHostIds(controllerWith([stoppedWslHost], true, { connState: 'reconnecting' }))
    ).toBeNull()
  })
})
