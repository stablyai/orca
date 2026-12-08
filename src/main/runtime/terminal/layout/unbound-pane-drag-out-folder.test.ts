// #30861: a pane dragged out before its terminal started kept the source tab's folder, not its own.
import { expect, it } from 'vitest'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { setupLayoutOwnerRuntime, WORKTREE_ID } from './orca-runtime-layout-owner-start-fixture'

const SPLIT_LEAF_ID = '33333333-3333-4333-8333-333333333333'
const PANE_FOLDER = '/workspace/packages/app'

it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  "starts a dragged-out pane's first shell in the pane's folder",
  async () => {
    const { runtime, spawn, session } = setupLayoutOwnerRuntime()
    await runtime.createTerminal(`id:${WORKTREE_ID}`)
    const [sourceTab] = session().tabsByWorktree[WORKTREE_ID] ?? []
    const sourceLayout = session().terminalLayoutsByTabId[sourceTab!.id]!
    const leafId = sourceLayout.activeLeafId!
    const split = await runtime.applyLayoutCommand({
      type: 'splitPane',
      workspace: WORKTREE_ID,
      tabId: sourceTab!.id,
      leafId,
      direction: 'vertical',
      newLeafId: SPLIT_LEAF_ID
    })
    expect(split.ok).toBe(true)
    spawn.mockClear()

    const moved = await runtime.applyLayoutCommand({
      type: 'movePaneToNewTab',
      workspace: WORKTREE_ID,
      tabId: sourceTab!.id,
      leafId: SPLIT_LEAF_ID,
      windowDetach: { ptyId: null, startupCwd: PANE_FOLDER }
    })
    expect(moved.ok).toBe(true)
    const newTabId = moved.ok ? moved.result.tabId : undefined
    expect(newTabId).toEqual(expect.any(String))
    // The window draws the new tab and asks main to start its pane.
    const started = await runtime.applyLayoutCommand({
      type: 'startPane',
      workspace: WORKTREE_ID,
      tabId: newTabId!,
      paneKey: makePaneKey(newTabId!, SPLIT_LEAF_ID)
    })
    expect(started.ok).toBe(true)
    await expect.poll(() => spawn.mock.calls.length).toBe(1)
    expect(spawn.mock.calls[0]![0]).toMatchObject({
      cwd: PANE_FOLDER,
      tabId: newTabId,
      leafId: SPLIT_LEAF_ID
    })
  }
)
