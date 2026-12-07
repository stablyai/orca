// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { appendParkedTerminalTabsToGraph } from '@/runtime/sync-runtime-graph/parked-terminal-tab-publication'
import { disposeAllParkedTerminalWatchers } from '../parking/output-watchers/terminal-parked-watcher-registry'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { RuntimeRendererSyncWindowGraph } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import TerminalPaneOverlayLayer from './TerminalPaneOverlayLayer'

vi.mock('./TerminalOverlaySlot', () => ({ TerminalOverlaySlot: () => null }))
// The daemon's snapshot-capability answer is the external boundary; the rest of the park policy stays real.
vi.mock(
  '../../terminal/provider-snapshots/terminal-provider-snapshot-capability',
  async (orig) => ({
    ...(await orig<object>()),
    terminalProviderAllowsParking: () => true
  })
)

const WT = 'repo::/wt-inactive'
const STARTUP_LEAF = '11111111-1111-4111-8111-111111111111'
const SPLIT_LEAF = '22222222-2222-4222-8222-222222222222'
const STARTUP_PTY = `${WT}@@startup`
const SPLIT_PTY = `${WT}@@split`

afterEach(() => {
  cleanup()
  disposeAllParkedTerminalWatchers()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('targeted background mount of an inactive worktree (#58721)', () => {
  it('keeps publishing the live tab the restriction did not admit', () => {
    vi.stubGlobal('window', {
      ...window,
      api: {
        pty: {
          onData: () => () => {},
          onReplay: () => () => {},
          onExit: () => () => {},
          setHiddenRendererPty: vi.fn()
        }
      }
    })
    useAppStore.setState({
      activeWorktreeId: 'wt-other',
      tabsByWorktree: {
        [WT]: [
          makeTab({ id: 'tab-startup', worktreeId: WT, ptyId: STARTUP_PTY }),
          makeTab({ id: 'tab-split', worktreeId: WT, ptyId: SPLIT_PTY })
        ]
      },
      terminalLayoutsByTabId: {
        'tab-startup': {
          root: { type: 'leaf', leafId: STARTUP_LEAF },
          activeLeafId: STARTUP_LEAF,
          expandedLeafId: null,
          ptyIdsByLeafId: { [STARTUP_LEAF]: STARTUP_PTY }
        },
        'tab-split': {
          root: { type: 'leaf', leafId: SPLIT_LEAF },
          activeLeafId: SPLIT_LEAF,
          expandedLeafId: null,
          ptyIdsByLeafId: { [SPLIT_LEAF]: SPLIT_PTY }
        }
      },
      unifiedTabsByWorktree: {
        [WT]: [
          makeUnifiedTab({
            id: 'u-startup',
            entityId: 'tab-startup',
            groupId: 'g',
            worktreeId: WT
          }),
          makeUnifiedTab({ id: 'u-split', entityId: 'tab-split', groupId: 'g', worktreeId: WT })
        ]
      },
      groupsByWorktree: {
        [WT]: [
          { id: 'g', worktreeId: WT, activeTabId: 'u-split', tabOrder: ['u-startup', 'u-split'] }
        ]
      },
      activeGroupIdByWorktree: { [WT]: 'g' }
    })

    // A CLI split on tab-split mounts only that tab of the inactive worktree.
    render(
      <TerminalPaneOverlayLayer
        worktreeId={WT}
        worktreePath="/repo/wt-inactive"
        isWorktreeActive={false}
        backgroundMountTabIds={new Set(['tab-split'])}
      />
    )

    const graph: RuntimeRendererSyncWindowGraph = { tabs: [], leaves: [], rendererGeneration: 'r' }
    appendParkedTerminalTabsToGraph(graph, useAppStore.getState(), new Set(), false)
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      expect(graph.mountedLeaves?.map((leaf) => [leaf.tabId, leaf.leafId, leaf.parked])).toEqual([
        ['tab-startup', STARTUP_LEAF, true]
      ])
    } else {
      expect(graph.tabs.map((tab) => tab.tabId)).toEqual(['tab-startup'])
      expect(graph.leaves.map((leaf) => leaf.ptyId)).toEqual([STARTUP_PTY])
    }
  })
})
