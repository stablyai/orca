// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { paneKeyOf } from '../../../../../../shared/workspace-layout/workspace-layout-model'
import {
  applyHostSleptTerminals,
  resetHostSleptTerminalsForTests
} from '@/components/terminal-pane/pty-transport/remote-runtime/attachment/host-slept-terminals'
import * as activationTerminalPrep from './activation-terminal-prep'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetHostSleptTerminalsForTests()
})

it('makes the repo of a workspace opened without a transition active', () => {
  const wtA = makeWorktree({ id: 'repo-a::/repo-a/feat', repoId: 'repo-a', path: '/repo-a/feat' })
  const wtB = makeWorktree({ id: 'repo-b::/repo-b/feat', repoId: 'repo-b', path: '/repo-b/feat' })
  const store = createTestStore()
  store.setState({
    worktreesByRepo: { 'repo-a': [wtA], 'repo-b': [wtB] },
    activeRepoId: 'repo-a',
    activeWorktreeId: wtA.id,
    activeWorkspaceKey: worktreeWorkspaceKey(wtA.id)
  })

  // As "Seen in", surface reveals and host reselects do: id (and host) only.
  store.getState().setActiveWorktree(wtB.id)

  expect(store.getState().activeWorktreeId).toBe(wtB.id)
  expect(store.getState().activeRepoId).toBe('repo-b')
})

it('keeps a repo made active after the workspace when the open workspace is reselected', () => {
  const wtA = makeWorktree({ id: 'repo-a::/repo-a/feat', repoId: 'repo-a', path: '/repo-a/feat' })
  const store = createTestStore()
  store.setState({
    worktreesByRepo: { 'repo-a': [wtA] },
    activeRepoId: 'repo-c',
    activeWorktreeId: wtA.id,
    activeWorkspaceKey: worktreeWorkspaceKey(wtA.id)
  })

  // As a terminal link or agent reveal in the open workspace does after Add repo, then Skip.
  store.getState().setActiveWorktree(wtA.id)

  expect(store.getState().activeRepoId).toBe('repo-c')
})

function seedTerminalWorkspace(
  store: ReturnType<typeof createTestStore>,
  worktreeId: string,
  ptyId: string,
  live: boolean
) {
  const wt = makeWorktree({ id: worktreeId, repoId: 'repo-a', path: '/repo-a/feat' })
  store.setState({
    worktreesByRepo: { 'repo-a': [wt] },
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: 'tab-1',
          ptyId,
          worktreeId,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          generation: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      'tab-1': {
        root: { type: 'leaf', leafId: 'pane:1' },
        activeLeafId: 'pane:1',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'pane:1': ptyId }
      }
    },
    ptyIdsByTabId: { 'tab-1': live ? [ptyId] : [] }
  })
}

it('skips deferred remount when a drawn workspace sleeps before activation prep runs', () => {
  vi.useFakeTimers()
  vi.spyOn(activationTerminalPrep, 'shouldDeferActivationTerminalPrep').mockReturnValue(true)
  const worktreeId = 'repo-a::/repo-a/feat'
  const ptyId = toRemoteRuntimePtyId('term-1', 'env-1')

  // Frame-owned path: pane start status marks sleeping while deferred prep is queued.
  const frameStore = createTestStore()
  seedTerminalWorkspace(frameStore, worktreeId, ptyId, true)
  frameStore.getState().setActiveWorktree(worktreeId)
  frameStore.setState({
    ptyIdsByTabId: { 'tab-1': [] },
    terminalPaneStartsByPaneKey: { [paneKeyOf('tab-1', 'pane:1')]: { status: 'sleeping' } }
  })
  vi.runAllTimers()
  expect(frameStore.getState().tabsByWorktree[worktreeId]?.[0]?.generation).toBe(1)

  // Session-tabs path: host sleep event marks the remote terminal sleeping without pane start state.
  const sessionStore = createTestStore()
  seedTerminalWorkspace(sessionStore, worktreeId, ptyId, true)
  sessionStore.getState().setActiveWorktree(worktreeId)
  applyHostSleptTerminals('env-1', {
    type: 'worktreeTerminalSleepState',
    worktreeId,
    generation: 1,
    phase: 'committed',
    ptyIds: ['pty-1'],
    terminalHandles: ['term-1']
  })
  sessionStore.setState({ ptyIdsByTabId: { 'tab-1': [] } })
  vi.runAllTimers()
  expect(sessionStore.getState().tabsByWorktree[worktreeId]?.[0]?.generation).toBe(1)
})

it('still bumps generation in deferred prep for non-sleep terminal death and on explicit wake', () => {
  vi.useFakeTimers()
  vi.spyOn(activationTerminalPrep, 'shouldDeferActivationTerminalPrep').mockReturnValue(true)
  const store = createTestStore()
  const worktreeId = 'repo-a::/repo-a/feat'
  const ptyId = toRemoteRuntimePtyId('term-1', 'env-1')
  seedTerminalWorkspace(store, worktreeId, ptyId, true)

  store.getState().setActiveWorktree(worktreeId)
  // PTY dies without any sleep marker (e.g. daemon restart).
  store.setState({ ptyIdsByTabId: { 'tab-1': [] } })
  vi.runAllTimers()

  expect(store.getState().tabsByWorktree[worktreeId]?.[0]?.generation).toBe(2)

  // Explicit activation of an already-slept workspace wakes it synchronously.
  const sleptStore = createTestStore()
  seedTerminalWorkspace(sleptStore, worktreeId, ptyId, false)
  applyHostSleptTerminals('env-1', {
    type: 'worktreeTerminalSleepState',
    worktreeId,
    generation: 1,
    phase: 'committed',
    ptyIds: ['pty-1'],
    terminalHandles: ['term-1']
  })
  sleptStore.getState().setActiveWorktree(worktreeId)

  expect(sleptStore.getState().tabsByWorktree[worktreeId]?.[0]?.generation).toBe(2)
})
