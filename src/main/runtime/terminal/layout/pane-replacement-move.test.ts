import { expect, it, vi } from 'vitest'
import { commitLeafMoveAndRekey } from '../../../ipc/pty/ipc/leaf-move'
import {
  setupMainOwnedWorkspace,
  WORKTREE_ID,
  TAB_ID,
  LEAF_A,
  LEAF_B,
  PTY_A,
  PTY_B
} from './main-owned-workspace-runtime-fixture'

const pane = { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_A }
const move = { ...pane, sourceTabId: TAB_ID, targetTabId: 'new-tab', ptyId: PTY_A }
const command = {
  workspace: WORKTREE_ID,
  tabId: TAB_ID,
  paneKey: `${TAB_ID}:${LEAF_A}`
}

it('moves the replacement when a window drags during the stop', async () => {
  const { runtime, bindPane, session } = await setupMainOwnedWorkspace({ split: true })
  const finish = runtime['paneStarter']().claimReplacement(pane, PTY_A)!
  const moving = runtime.applyLayoutCommand({
    type: 'movePaneToNewTab',
    workspace: WORKTREE_ID,
    tabId: TAB_ID,
    leafId: LEAF_A,
    windowDetach: { ptyId: PTY_A }
  })
  bindPane(TAB_ID, LEAF_A, 'new')
  finish('new')
  const reply = await moving
  expect(reply).toMatchObject({ ok: true, result: { ptyId: 'new' } })
  const tab = reply.ok && reply.result.tabId
  expect(tab && session().terminalLayoutsByTabId[tab]?.ptyIdsByLeafId?.[LEAF_A]).toBe('new')
})

it('refuses to join another tab with a different process than the drag captured', async () => {
  const { runtime, session } = await setupMainOwnedWorkspace({ split: true })
  const detached = await runtime.applyLayoutCommand({
    type: 'movePaneToNewTab',
    workspace: WORKTREE_ID,
    tabId: TAB_ID,
    leafId: LEAF_B,
    windowDetach: { ptyId: PTY_B }
  })
  if (!detached.ok || !detached.result.tabId) {
    throw new Error('missing destination tab')
  }
  const before = session()
  const finish = runtime['paneStarter']().claimReplacement(pane, PTY_A)!
  const moving = runtime.applyLayoutCommand({
    type: 'movePaneToTab',
    workspace: WORKTREE_ID,
    tabId: TAB_ID,
    expectedPtyId: PTY_A,
    leafId: LEAF_A,
    targetTabId: detached.result.tabId,
    targetLeafId: LEAF_B,
    side: 'right'
  })
  finish('replacement')
  expect(await moving).toMatchObject({ ok: false, code: 'pty_mismatch' })
  expect(session()).toEqual(before)
})

it('holds the fallback drag while unbound, including a window-only move', async () => {
  const { runtime } = await setupMainOwnedWorkspace({ split: true })
  const seen: (string | null)[] = []
  const store = {
    moveTerminalLeafToNewTab: async ({ ptyId }: { ptyId: string | null }) => {
      seen.push(ptyId)
      return { status: 'not_held' } as const
    }
  }
  const finish = runtime['paneStarter']().claimReplacement(pane, PTY_A)!
  await runtime.applyLayoutCommand({
    type: 'releasePaneTerminal',
    workspace: WORKTREE_ID,
    tabId: TAB_ID,
    leafId: LEAF_A,
    ptyId: PTY_A
  })
  const moving = commitLeafMoveAndRekey({ runtime, store }, move)
  expect(seen).toEqual([])
  finish('new')
  expect(await moving).toEqual({ status: 'refused', reason: 'pty_mismatch' })
  expect(seen).toEqual(['new'])
  const ordinary = commitLeafMoveAndRekey({ runtime, store }, move)
  expect(seen).toEqual(['new', PTY_A])
  expect(await ordinary).toEqual({ status: 'not_held' })
})

it('refuses a timed-out drag without freeing the replacement', async () => {
  const { runtime } = await setupMainOwnedWorkspace()
  vi.useFakeTimers()
  try {
    const finish = runtime['paneStarter']().claimReplacement(pane, PTY_A)!
    const moving = commitLeafMoveAndRekey({ runtime }, move)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await moving).toEqual({ status: 'refused', reason: 'pty_mismatch' })
    const joining = runtime.ensureRestoredPaneStarted(pane)
    finish('new')
    expect(await joining).toEqual({ id: 'new' })
  } finally {
    vi.useRealTimers()
  }
})

it('refuses a second Restart on the newly bound process before create returns', async () => {
  const { runtime, bindPane } = await setupMainOwnedWorkspace()
  const finish = runtime['paneStarter']().claimReplacement(pane, PTY_A)!
  bindPane(TAB_ID, LEAF_A, 'new')
  const restart = runtime['layoutCommandRun']({ type: 'restartPane', ...command })
  expect(restart?.stopBeforeWrite?.(['new'])).toBe(false)
  runtime.markPtyStopRequested('new')
  const start = runtime['layoutCommandRun']({ type: 'startPane', ...command })
  expect(start?.live?.retiresBinding?.(command.paneKey, 'new')).toBe(false)
  finish()
  expect((await runtime.settledPaneForAttach(pane)).ptyId).toBeUndefined()
})
