import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'

// One write moves a terminal between workspaces, naming its new workspace before its old one.
const FROM = 'wt-from'
const TO = 'wt-to'
const TAB = 'tab-agent'
const LEAF = '11111111-1111-4111-8111-111111111111'
const PANE = makePaneKey(TAB, LEAF)

const listed = (worktreeId: string) =>
  useAppStore
    .getState()
    .agentStatusByPaneKey.projection.list(worktreeId)
    .map((row) => row.paneKey)

beforeEach(() => {
  useAppStore.setState({
    runtimeAgentOrchestrationByPaneKey: {},
    unifiedTabsByWorktree: {},
    tabsByWorktree: {
      [TO]: [],
      [FROM]: [makeTab({ id: TAB, worktreeId: FROM, title: '✳ Claude Code' })]
    },
    ptyIdsByTabId: { [TAB]: ['pty-1'] },
    terminalLayoutsByTabId: {
      [TAB]: { root: { type: 'leaf', leafId: LEAF }, activeLeafId: LEAF, expandedLeafId: null }
    }
  })
})

// Two-pass cross-workspace terminal tab moves are gated behind ORCA_LAYOUT_OWNER_IS_MAIN on layout-reland.
it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'keeps a terminal agent row when one write moves its tab to another workspace',
  () => {
    expect(listed(FROM)).toEqual([PANE])
    const { tabsByWorktree } = useAppStore.getState()
    useAppStore.setState({
      tabsByWorktree: replaceTabBuckets(tabsByWorktree, [
        [TO, [makeTab({ id: TAB, worktreeId: TO, title: '✳ Claude Code' })]],
        [FROM, []]
      ])
    })
    expect(listed(TO)).toEqual([PANE])
    expect(listed(FROM)).toEqual([])
  }
)
