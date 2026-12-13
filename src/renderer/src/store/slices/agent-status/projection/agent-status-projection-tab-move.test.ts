import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'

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

it('keeps a terminal agent row when one write moves its tab to another workspace', () => {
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
})
