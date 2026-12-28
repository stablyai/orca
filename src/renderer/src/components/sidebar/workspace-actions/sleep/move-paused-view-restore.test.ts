// An undone move wakes, without a click, what each window showed when the move paused it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  clearPaneSleepingInView,
  isPaneSleepingInView
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { createProjectMovePauseFollower } from './project-move-pause-follower'

const WT = 'repo-1::/work/wt'
const LEAF = '11111111-1111-4111-8111-111111111111'
const PANE = makePaneKey('tab-1', LEAF)

beforeEach(() => {
  useAppStore.setState({
    workspaceSessionReady: true,
    activeView: 'terminal',
    activeWorktreeId: WT,
    worktreesByRepo: { 'repo-1': [makeWorktree({ id: WT, repoId: 'repo-1', hostId: 'local' })] },
    tabsByWorktree: {
      [WT]: [
        {
          id: 'tab-1',
          ptyId: 'pty-1',
          worktreeId: WT,
          title: 'bash',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          generation: 0
        }
      ]
    },
    ptyIdsByTabId: { 'tab-1': ['pty-1'] },
    terminalLayoutsByTabId: {
      'tab-1': { root: { type: 'leaf', leafId: LEAF }, activeLeafId: LEAF, expandedLeafId: null }
    }
  })
})
afterEach(() => {
  clearPaneSleepingInView(PANE)
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

/** A pause sleeps twice: before the move's snapshot, and again behind its fence. */
async function pauseTwice() {
  const follower = createProjectMovePauseFollower(() => {})
  for (const requestId of ['before', 'fenced']) {
    await follower.request({ requestId, protocol: 1, phase: 'prepare', worktreeIds: [WT] })
    follower.follow({ worktreeId: WT, phase: 'started', projectMovePauseId: requestId })
    follower.follow({
      worktreeId: WT,
      phase: 'ended',
      slept: true,
      stoppedPtyIds: null,
      records: null,
      projectMovePauseId: requestId
    })
    await vi.waitFor(() => expect(useAppStore.getState().ptyIdsByTabId['tab-1'] ?? []).toEqual([]))
    await follower.request({ requestId, protocol: 1, phase: 'release' })
  }
  return follower
}

const generation = () => useAppStore.getState().tabsByWorktree[WT]?.[0]?.generation

it.each(['terminal', 'settings'] as const)(
  'gives the paused workspace back behind the %s page, terminals waking',
  async (activeView) => {
    useAppStore.setState({ activeView })
    const follower = await pauseTwice()
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    await follower.request({ phase: 'resume', worktreeIds: [WT], when: 'now' })
    expect(useAppStore.getState()).toMatchObject({ activeWorktreeId: WT, activeView })
    expect(generation()).toBeGreaterThan(0)
  }
)

it('leaves asleep a workspace the user put to sleep since', async () => {
  const follower = await pauseTwice()
  follower.follow({ worktreeId: WT, phase: 'started' })
  await follower.request({ phase: 'resume', worktreeIds: [WT], when: 'now' })
  expect(useAppStore.getState().activeWorktreeId).toBeNull()
})

it('wakes the terminals a tab window kept showing asleep', async () => {
  vi.stubGlobal('window', { api: { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } } })
  const follower = await pauseTwice()
  expect(isPaneSleepingInView(PANE)).toBe(true)
  const asleep = generation()!
  await follower.request({ phase: 'resume', worktreeIds: [WT], when: 'now' })
  expect(isPaneSleepingInView(PANE)).toBe(false)
  expect(generation()).toBeGreaterThan(asleep)
})

it('leaves asleep, in a tab window, a workspace the user put to sleep since', async () => {
  vi.stubGlobal('window', { api: { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } } })
  const follower = await pauseTwice()
  const asleep = generation()
  follower.follow({ worktreeId: WT, phase: 'started' })
  await follower.request({ phase: 'resume', worktreeIds: [WT], when: 'now' })
  expect(isPaneSleepingInView(PANE)).toBe(true)
  expect(generation()).toBe(asleep)
})

it('keeps waiting for the user after a pause that ended with the distro stopped', async () => {
  const follower = await pauseTwice()
  vi.stubGlobal('window', new EventTarget())
  await follower.request({ phase: 'resume', worktreeIds: [WT], when: 'user-input' })
  await follower.request({ phase: 'resume', worktreeIds: [WT], when: 'now' })
  expect(useAppStore.getState().activeWorktreeId).toBeNull()
})
