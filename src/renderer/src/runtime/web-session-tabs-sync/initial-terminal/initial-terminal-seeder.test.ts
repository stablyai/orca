import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '../../../store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  serverWorkspaceAwaitsFirstSurface,
  takeServerWorkspaceUserOpen
} from './empty-server-workspace-default-surface'
import { createInitialTerminalSeeder } from './initial-terminal-seeder'
import {
  ENV,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import type { SessionTabsStreamEvent } from '../state'

const emptyFrame: SessionTabsStreamEvent = { type: 'snapshot', ...makeSnapshot([]) }

describe('reseeding a server workspace the user emptied', () => {
  beforeEach(() => {
    resetWebSessionTabsSyncTestState()
    useAppStore.setState({ tabsByWorktree: { [WT]: [] } })
  })

  it('reseeds on the first host answer after the user opens it', () => {
    noteUserWorkspaceSwitch(WT)
    expect(createInitialTerminalSeeder(ENV, WT).decide(emptyFrame, true)).toBe(true)
  })

  it('does not reseed on a later frame, so closing the last terminal sticks', () => {
    noteUserWorkspaceSwitch(WT)
    expect(createInitialTerminalSeeder(ENV, WT).decide(emptyFrame, false)).toBe(false)
  })

  it('does not reseed once a seeder has consumed the open', () => {
    noteUserWorkspaceSwitch(WT)
    expect(takeServerWorkspaceUserOpen(WT)).toBe(true)
    expect(createInitialTerminalSeeder(ENV, WT).decide(emptyFrame, true)).toBe(false)
  })
})

describe('a server workspace awaiting a delete retry', () => {
  const previous = {
    activeWorktreeId: useAppStore.getState().activeWorktreeId,
    activeWorkspaceExecutionHostId: useAppStore.getState().activeWorkspaceExecutionHostId,
    worktreesByRepo: useAppStore.getState().worktreesByRepo
  }

  afterEach(() => {
    useAppStore.setState({
      activeWorktreeId: previous.activeWorktreeId,
      activeWorkspaceExecutionHostId: previous.activeWorkspaceExecutionHostId,
      worktreesByRepo: previous.worktreesByRepo ?? {}
    })
  })

  it('is not an empty workspace, so the server seeders leave the locked folder alone', () => {
    useAppStore.setState({
      activeWorktreeId: WT,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      tabsByWorktree: { [WT]: [] },
      worktreesByRepo: {
        repo: [
          makeWorktree({
            id: WT,
            repoId: 'repo',
            path: '/worktree',
            removalError: '/worktree is open in another program.'
          })
        ]
      }
    })

    expect(serverWorkspaceAwaitsFirstSurface(WT)).toBe(false)
  })
})
