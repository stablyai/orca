import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type {
  RuntimeMobileSessionClientTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeSyncedTab } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { buildHeadlessMobileSessionTerminalTabs } from '../../terminal/surface/mobile-session-terminal-projection'
import { buildRuntimeMobileAgentStatus } from './runtime-mobile-agent-status-builder'
import { projectRuntimeMobileSessionTabs } from './runtime-mobile-session-projection'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'

// Why a fixed clock: the projection compares status ages against the current time.
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0)
const WORKTREE = 'repo-1::/work/orca'
const LEAVES = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444'
]
const SPLIT_LAYOUT: TerminalLayoutSnapshot = {
  root: {
    type: 'split',
    direction: 'horizontal',
    first: { type: 'leaf', leafId: LEAVES[0] },
    second: {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', leafId: LEAVES[1] },
      second: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', leafId: LEAVES[2] },
        second: { type: 'leaf', leafId: LEAVES[3] }
      }
    }
  },
  activeLeafId: LEAVES[0],
  expandedLeafId: null
}

function status(
  agentType: AgentStatusEntry['agentType'],
  state: AgentStatusEntry['state'],
  prompt: string
): AgentStatusEntry {
  const now = NOW
  return {
    state,
    prompt,
    agentType,
    paneKey: 'unused',
    updatedAt: now,
    stateStartedAt: now,
    stateHistory: []
  }
}

function projectTitles(tabs: RuntimeMobileSessionTerminalTab[]): string[] {
  const syncedTab: RuntimeSyncedTab = {
    tabId: 'split',
    worktreeId: WORKTREE,
    title: 'pnpm dev',
    activeLeafId: null,
    layout: null
  }
  const host: RuntimeMobileSessionProjectionHost = {
    tabs: new Map([['split', syncedTab]]),
    leaves: new Map(),
    ptysById: new Map(),
    getPtyAvailability: () => null,
    isSessionTitlePublisher: () => false,
    getLiveBrowserTabs: () => new Map(),
    isRendererOwnedMobileBrowserTab: () => false,
    getProviderSessionRows: () => [],
    getProviderSessionSnapshot: () => [],
    getStatusRows: () => [],
    getLeafKey: (tabId, leafId) => `${tabId}\0${leafId}`,
    findPty: () => null,
    getRetainedStatus: () => null,
    getTrackedTitle: () => null,
    getUntypedLaunchSessionOptions: () => undefined,
    getTitleDisplayClear: () => null,
    issuePtyHandle: () => {
      throw new Error('no live pty in this fixture')
    },
    recordPty: () => {
      throw new Error('no live pty in this fixture')
    },
    buildPtyStatus: (pty, tab, handle, retained, getRows) =>
      buildRuntimeMobileAgentStatus(pty, tab, handle, retained, getRows, {
        getPaneKey: () => 'unused',
        getLeaf: () => null,
        getTrackedTitle: () => null
      }),
    sanitizeGroups: (groups) => groups,
    pruneGroupLayout: (layout) => layout ?? null,
    collectTabIds: (all: readonly RuntimeMobileSessionClientTab[]) =>
      new Set(all.map((tab) => tab.id))
  }
  const result = projectRuntimeMobileSessionTabs(
    {
      worktree: WORKTREE,
      publicationEpoch: 'desktop:1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: tabs[0].id,
      activeTabType: 'terminal',
      tabs
    },
    host
  )
  return result.tabs.map((tab) => tab.title)
}

describe('phone terminal surface titles', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('names each split pane from its own inputs and leaves a lone pane on the tab ranking', () => {
    const pane = (leafId: string, extra: Partial<RuntimeMobileSessionTerminalTab>) => ({
      type: 'terminal' as const,
      id: `split::${leafId}`,
      parentTabId: 'split',
      leafId,
      title: 'Terminal',
      customTitle: 'My split',
      isActive: false,
      parentLayout: SPLIT_LAYOUT,
      ...extra
    })
    const titles = projectTitles([
      pane(LEAVES[0], {
        title: '⠂ Fix git fetch maintenance lock',
        isActive: true,
        agentStatus: status('claude', 'working', 'Fix git fetch maintenance lock')
      }),
      pane(LEAVES[1], { agentStatus: status('codex', 'blocked', 'Review PR #55199 CI failures') }),
      pane(LEAVES[2], { title: 'pnpm dev' }),
      pane(LEAVES[3], {}),
      {
        type: 'terminal',
        id: `solo::${LEAVES[0]}`,
        parentTabId: 'solo',
        leafId: LEAVES[0],
        title: '✳ Claude Code',
        customTitle: 'Solo renamed',
        isActive: false
      }
    ])
    expect(titles).toEqual([
      'Fix git fetch maintenance lock',
      'Review PR #55199 CI failures',
      'pnpm dev',
      'orca',
      'Solo renamed'
    ])
  })

  it('disambiguates multiple unsplit plain-shell tabs per worktree on phone while keeping split panes plain', () => {
    const titles = projectTitles([
      {
        type: 'terminal',
        id: `shell-1::${LEAVES[0]}`,
        parentTabId: 'shell-1',
        leafId: LEAVES[0],
        title: 'Terminal 1',
        isActive: true
      },
      {
        type: 'terminal',
        id: `shell-2::${LEAVES[1]}`,
        parentTabId: 'shell-2',
        leafId: LEAVES[1],
        title: 'Terminal 2',
        isActive: false
      },
      {
        type: 'terminal',
        id: `shell-3::${LEAVES[2]}`,
        parentTabId: 'shell-3',
        leafId: LEAVES[2],
        title: 'orca · 3',
        isActive: false
      },
      {
        type: 'terminal',
        id: `shell-web::${LEAVES[3]}`,
        parentTabId: 'shell-web',
        leafId: LEAVES[3],
        title: 'zsh',
        startupCwd: '/work/orca/apps/web',
        isActive: false
      },
      {
        type: 'terminal',
        id: `shell-cmd::${LEAVES[0]}`,
        parentTabId: 'shell-cmd',
        leafId: LEAVES[0],
        title: 'pnpm dev',
        isActive: false
      },
      // Split tab panes stay plain "orca" rather than taking a tab-level suffix.
      {
        type: 'terminal',
        id: `split-plain::${LEAVES[0]}`,
        parentTabId: 'split-plain',
        leafId: LEAVES[0],
        title: 'Terminal',
        parentLayout: SPLIT_LAYOUT,
        isActive: false
      },
      {
        type: 'terminal',
        id: `split-plain::${LEAVES[1]}`,
        parentTabId: 'split-plain',
        leafId: LEAVES[1],
        title: 'Terminal',
        parentLayout: SPLIT_LAYOUT,
        isActive: false
      }
    ])
    expect(titles).toEqual(['orca', 'orca · 2', 'orca · 3', 'web', 'pnpm dev', 'orca', 'orca'])
  })

  it('never stamps the tab name or default title on headless split leaves', () => {
    const tab: TerminalTab = {
      id: 'split',
      ptyId: null,
      worktreeId: WORKTREE,
      title: 'pnpm dev',
      customTitle: 'My split',
      defaultTitle: 'Build box',
      color: null,
      sortOrder: 0,
      createdAt: 0
    }
    const session: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: WORKTREE,
      activeTabId: 'split',
      activeTabIdByWorktree: { [WORKTREE]: 'split' },
      tabsByWorktree: { [WORKTREE]: [tab] },
      terminalLayoutsByTabId: {
        split: { ...SPLIT_LAYOUT, titlesByLeafId: { [LEAVES[1]]: 'Renamed pane' } }
      }
    }
    const titles = buildHeadlessMobileSessionTerminalTabs(WORKTREE, [tab], session).map(
      (surface) => surface.title
    )
    expect(titles).toEqual(['Terminal', 'Renamed pane', 'Terminal', 'Terminal'])
  })
})
