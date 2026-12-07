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
  DesktopLinkPairingBanner: () => null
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
  health: 'disconnected',
  relay: 'unavailable',
  stoppedOnDesktop: true,
  wsl: { distro: 'Ubuntu' }
}
const NOTICE =
  'Projects on WSL distro Ubuntu aren’t available: the distro is stopped. Open Orca on Workstation to start it.'

function controllerWith(
  serverHosts: MobileRelayHost[],
  withRows: boolean,
  search = ''
): HostScreenController {
  // The list counts sections only; its rows draw through mocked components.
  const sections = withRows ? [{ key: 'all', title: 'All', data: [{}] }] : []
  const controller = {
    actions: {},
    activeWorktreeScroll: {},
    catalog: { refreshing: false, onRefresh: () => Promise.resolve() },
    collapsedGroups: new Set<string>(),
    connState: 'connected',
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

  function texts(controller: HostScreenController): string[] {
    act(() => {
      renderer = create(createElement(HostWorkspaceList, { controller, bottomBarHeight: 0 }))
    })
    return (renderer?.root.findAll((node) => String(node.type) === 'Text') ?? []).map((node) =>
      [node.props.children].flat().join('')
    )
  }

  it('shows the notice under the title while the desktop still has rows', () => {
    expect(texts(controllerWith([stoppedWslHost], true))).toContain(NOTICE)
  })

  it('shows the notice on an empty desktop', () => {
    expect(texts(controllerWith([stoppedWslHost], false))).toContain(NOTICE)
  })

  it('shows the notice when a search matches nothing', () => {
    expect(texts(controllerWith([stoppedWslHost], false, 'api'))).toContain(NOTICE)
  })

  it('adds no line for a connected WSL host', () => {
    const ready = { ...stoppedWslHost, health: 'available', relay: 'ready' } as const
    const { stoppedOnDesktop: _stopped, ...connected } = ready
    expect(texts(controllerWith([connected], true)).join('\n')).not.toContain('aren’t available')
  })
})
