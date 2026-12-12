import { expect, it } from 'vitest'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { parseWorkspaceSessionSalvaging } from '../../../../../shared/workspace-session/workspace-session-salvage'
import { TEST_REPO } from '../../repos/repo.test-fixture'
import { makeTab } from '../../terminals/testing/terminal-tab.test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import { makeTabGroup, makeUnifiedTab } from './tab-group.test-fixture'

const WORKTREE = `${TEST_REPO.id}::${TEST_REPO.path}`
const GROUP = 'g1'
const TERMINAL = 'shell1'
const UNIFIED = 'unified1'
const AGENT_TITLE = '⠋ Claude Code'

function restartWithAgentTitle(customTitle: string | null) {
  const catalog = {
    repos: [TEST_REPO],
    worktreesByRepo: {
      [TEST_REPO.id]: [makeWorktree({ id: WORKTREE, repoId: TEST_REPO.id, path: TEST_REPO.path })]
    }
  }
  const before = createTestStore()
  before.setState({
    ...catalog,
    activeWorktreeId: WORKTREE,
    tabsByWorktree: {
      [WORKTREE]: [
        makeTab({ id: TERMINAL, worktreeId: WORKTREE, generatedTitle: 'Review tests', customTitle })
      ]
    },
    unifiedTabsByWorktree: {
      [WORKTREE]: [
        makeUnifiedTab({
          id: UNIFIED,
          entityId: TERMINAL,
          groupId: GROUP,
          worktreeId: WORKTREE,
          customLabel: customTitle
        })
      ]
    },
    groupsByWorktree: {
      [WORKTREE]: [
        makeTabGroup({ id: GROUP, worktreeId: WORKTREE, tabOrder: [UNIFIED], activeTabId: UNIFIED })
      ]
    }
  })
  before.getState().setRuntimePaneTitle(TERMINAL, 1, AGENT_TITLE, {
    alsoTabTitle: true,
    rawTitle: AGENT_TITLE
  })
  const saved = buildWorkspaceSessionPayload(before.getState())
  expect(saved.unifiedTabs?.[WORKTREE]?.[0]?.label).toBe(AGENT_TITLE)
  const parsed = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(saved)))
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }

  const restarted = createTestStore()
  restarted.setState(catalog)
  restarted.getState().hydrateWorkspaceSession(parsed.value)
  restarted.getState().hydrateTabsSession(parsed.value)
  restarted.getState().reconcileWorktreeTabModels([WORKTREE])
  return restarted.getState()
}

it('restores a terminal and its unified label from the same neutral title after restart', () => {
  const after = restartWithAgentTitle(null)
  expect(after.tabsByWorktree[WORKTREE]?.[0]?.title).toBe('Terminal 1')
  expect(after.unifiedTabsByWorktree[WORKTREE]?.[0]).toMatchObject({
    label: 'Terminal 1',
    generatedLabel: 'Review tests'
  })
})

it('keeps a renamed terminal label after restart', () => {
  const after = restartWithAgentTitle('Deploy shell')
  expect(after.tabsByWorktree[WORKTREE]?.[0]).toMatchObject({
    title: 'Deploy shell',
    customTitle: 'Deploy shell'
  })
  expect(after.unifiedTabsByWorktree[WORKTREE]?.[0]).toMatchObject({
    label: 'Deploy shell',
    customLabel: 'Deploy shell'
  })
})
