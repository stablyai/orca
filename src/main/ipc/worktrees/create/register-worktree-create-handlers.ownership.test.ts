import { describe, expect, it } from 'vitest'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import {
  OWNERSHIP_TEST_HOST as HOST,
  REPO_A,
  WS_1,
  WS_2,
  createWindowOwnershipTestHarness,
  makeOwnershipRow as makeRow,
  wsClaim
} from '../../../runtime/window-ownership/window-ownership-service.test-fixture'
import { finalizeCreatedWorktreeOwnership } from './register-worktree-create-handlers'

describe('finalizeCreatedWorktreeOwnership', () => {
  it('claims a newly created worktree in a secondary workspace window without pre-selecting it (avoiding duplicate Blank Terminal)', async () => {
    const ws1 = makeRow(WS_1, REPO_A)
    const ws2 = makeRow(WS_2, REPO_A)
    const h = createWindowOwnershipTestHarness({ rows: [ws1, ws2] })

    const wsWin = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    expect(wsWin.ok).toBe(true)
    if (!wsWin.ok) {
      return
    }
    h.selected.length = 0
    h.focused.length = 0

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sender is passed opaque to resolveSenderWindow/sendToSenderWindow stubs in this test.
    const fakeSender = {} as Electron.WebContents
    const ownerWindowKey = await finalizeCreatedWorktreeOwnership(
      {
        noteWorkspaceCreated: () => Promise.resolve(),
        resolveWorkspaceIdentity: (id) => workspaceIdentityOf(HOST, id),
        windowOwnership: h.service
      },
      {
        resolveSenderWindow: () => ({ windowKey: wsWin.windowKey, kind: 'workspace' }),
        ownerOf: (ws) => h.service.ownerOf(ws),
        sendToSenderWindow: () => {}
      },
      fakeSender,
      REPO_A,
      ws2,
      HOST
    )

    expect(ownerWindowKey).toBe(wsWin.windowKey)
    expect(h.service.ownerOf(workspaceIdentityOf(HOST, WS_2))).toBe(wsWin.windowKey)
    // Creator launch flow selects the workspace and opens its startup surface; claiming must not pre-select and spawn a duplicate Blank Terminal.
    expect(h.selected).toEqual([])
    expect(h.focused).toContainEqual({ windowKey: wsWin.windowKey, mode: 'focus' })
  })
})
