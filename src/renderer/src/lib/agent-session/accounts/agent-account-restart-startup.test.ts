import { beforeEach, expect, it } from 'vitest'
import { makeStatusEntry } from '@/components/activity/threads/activity-thread-projection.test-fixture'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { resolveAgentAccountRestartResumeStartup } from './agent-account-restart-startup'

const LEAF = '11111111-1111-4111-8111-111111111111'

beforeEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

it.each([undefined, '/a/moved/docs'])(
  'resumes in the moved folder after an account switch (tab start folder %s)',
  (startupCwd) => {
    const worktreeId = 'r1::/a/moved'
    const paneKey = makePaneKey('tab-1', LEAF)
    useAppStore.setState({
      worktreesByRepo: {
        r1: [
          makeWorktree({
            id: worktreeId,
            repoId: 'r1',
            path: '/a/moved',
            priorWorktreeIds: ['r1::/a/proj']
          })
        ]
      },
      tabsByWorktree: { [worktreeId]: [makeTab({ id: 'tab-1', worktreeId, startupCwd })] },
      agentStatusByPaneKey: useAppStore.getState().agentStatusByPaneKey.replace([
        [
          paneKey,
          makeStatusEntry(paneKey, {
            providerSession: { key: 'session_id', id: 's-1', cwd: '/a/proj/src' }
          })
        ]
      ])
    })
    const startup = resolveAgentAccountRestartResumeStartup('claude', {
      tabId: 'tab-1',
      leafId: LEAF,
      worktreeId
    })
    expect(startup?.command).toMatch(/^cd '\/a\/moved\/src' && /)
  }
)
