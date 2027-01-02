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

it('refuses to join another tab with a different process than the drag captured', async () => {
  const { runtime, session } = await setupMainOwnedWorkspace({ split: true })
  const detached = await runtime.parts.layout.applyLayoutCommand({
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
  const finish = runtime.parts.restoredPanes.paneStarter().claimReplacement(pane, PTY_A)!
  const moving = runtime.parts.layout.applyLayoutCommand({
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

it('refuses a timed-out drag without freeing the replacement', async () => {
  const { runtime } = await setupMainOwnedWorkspace()
  vi.useFakeTimers()
  try {
    const finish = runtime.parts.restoredPanes.paneStarter().claimReplacement(pane, PTY_A)!
    const moving = commitLeafMoveAndRekey({ runtime }, move)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await moving).toEqual({ status: 'refused', reason: 'pty_mismatch' })
    const joining = runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane)
    finish('new')
    expect(await joining).toEqual({ id: 'new' })
  } finally {
    vi.useRealTimers()
  }
})

it('refuses a second Restart on the newly bound process before create returns', async () => {
  const { runtime, bindPane } = await setupMainOwnedWorkspace()
  const finish = runtime.parts.restoredPanes.paneStarter().claimReplacement(pane, PTY_A)!
  bindPane(TAB_ID, LEAF_A, 'new')
  const restart = runtime.parts.layout['commandWrites']['runs'].runFor({
    type: 'restartPane',
    ...command
  })
  expect(restart?.stopBeforeWrite?.(['new'])).toBe(false)
  runtime.parts.ptyHost.markPtyStopRequested('new')
  const start = runtime.parts.layout['commandWrites']['runs'].runFor({
    type: 'startPane',
    ...command
  })
  expect(start?.live?.retiresBinding?.(command.paneKey, 'new')).toBe(false)
  finish()
  expect((await runtime.parts.mobileTerminals.settledPaneForAttach(pane)).ptyId).toBeUndefined()
})

// Without the exit status, viewing the new tab runs the pane's startup command again.
it('keeps a finished pane exited when it moves to its own tab', async () => {
  const { runtime } = await setupMainOwnedWorkspace({ split: true })
  runtime.parts.records.paneStarts.noteExited(`${TAB_ID}:${LEAF_B}`, 1, PTY_B)
  const detached = await runtime.parts.layout.applyLayoutCommand({
    type: 'movePaneToNewTab',
    workspace: WORKTREE_ID,
    tabId: TAB_ID,
    leafId: LEAF_B,
    windowDetach: { ptyId: PTY_B }
  })
  if (!detached.ok || !detached.result.tabId) {
    throw new Error('missing destination tab')
  }
  const moved = { worktreeId: WORKTREE_ID, tabId: detached.result.tabId, leafId: LEAF_B }
  expect(await runtime.parts.mobileTerminals.settledPaneForAttach(moved)).toMatchObject({
    ptyId: PTY_B,
    consumed: true,
    start: { status: 'exited', exitCode: 1 }
  })
})

// A view that asks in between finds no start and no terminal, and stays on the stopped one's screen.
it('shows a replaced pane starting from the stop until its new terminal binds', async () => {
  const { runtime } = await setupMainOwnedWorkspace()
  const shown = runtime.parts.records.paneStarts.sources().paneStartFact!
  const finish = runtime.parts.restoredPanes.paneStarter().claimReplacement(pane, PTY_A)!
  expect(shown(command.paneKey, `${PTY_A}#1`)).toEqual({ status: 'starting' })
  expect(shown(command.paneKey, '#1')).toEqual({ status: 'starting' })
  expect(shown(command.paneKey, 'replacement#2')).toBeNull()
  finish('replacement')
  expect(shown(command.paneKey, 'replacement#2')).toBeNull()
})
