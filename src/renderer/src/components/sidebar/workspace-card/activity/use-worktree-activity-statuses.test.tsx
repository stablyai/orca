// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { LineageChildRef } from '../../../../../../shared/sidebar-list/row-types'
import {
  useHostScopedWorktreeActivityStatuses,
  worktreeActivityKey
} from './use-worktree-activity-statuses'

afterEach(cleanup)

// A collapsed parent's roll-up must not light up for a same-ID twin's agent on another paired host.
it('reads each child on its own host, so a twin on another host does not roll up', () => {
  const id = 'repo::/workspace'
  useAppStore.setState({
    repos: [{ id: 'repo', path: '/workspace', displayName: 'repo', badgeColor: '', addedAt: 0 }],
    worktreesByRepo: {
      repo: [
        makeWorktree({ id, repoId: 'repo', hostId: 'local' }),
        makeWorktree({ id, repoId: 'repo', hostId: 'runtime:remote' })
      ]
    },
    tabsByWorktree: {
      [id]: [
        makeTab({ id: 'own', worktreeId: id, ptyId: 'own-pty', title: 'Shell' }),
        makeTab({ id: 'twin', worktreeId: id, ptyId: 'remote:remote@@twin', title: 'Shell' })
      ]
    },
    unifiedTabsByWorktree: {},
    ptyIdsByTabId: { own: ['own-pty'], twin: ['remote:remote@@twin'] },
    terminalLayoutsByTabId: {},
    runtimePaneTitlesByTabId: {}
  })
  useAppStore
    .getState()
    .setAgentStatus(
      'twin:1',
      { state: 'blocked', prompt: 'Confirm', agentType: 'claude' },
      undefined,
      undefined,
      { tabId: 'twin', worktreeId: id }
    )
  const local: LineageChildRef = { id, hostId: 'local' }
  const remote: LineageChildRef = { id, hostId: 'runtime:remote' }
  const { result } = renderHook(() => useHostScopedWorktreeActivityStatuses([local, remote]))
  expect(result.current.get(worktreeActivityKey(local))).not.toBe('permission')
  expect(result.current.get(worktreeActivityKey(remote))).toBe('permission')
  expect(result.current.size).toBe(2)
})
