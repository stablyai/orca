import { afterEach, describe, expect, it } from 'vitest'
import { seedRecordedWslMove } from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { shouldDropWslMoveProjectUpdate, WslMoveProjectFencedError } from './wsl-move-scope-guard'
import { isPassiveWorkspaceUpdate } from './wsl-move-passive-workspace-update'

let cleanup = (): void => {}
afterEach(() => {
  cleanup()
  cleanup = () => {}
})

describe('unread raises on a moving or moved project', () => {
  it('counts a stamped unread raise as an edit, not passive bookkeeping', () => {
    expect(isPassiveWorkspaceUpdate({ isUnread: true, lastActivityAt: 1 })).toBe(false)
    expect(isPassiveWorkspaceUpdate({ isUnread: true })).toBe(false)
    expect(isPassiveWorkspaceUpdate({ lastActivityAt: 1 })).toBe(true)
    expect(isPassiveWorkspaceUpdate({ isUnread: false, lastActivityAt: 1 })).toBe(true)
  })

  it('refuses the raise instead of dropping it, so the unread mark never silently vanishes', async () => {
    cleanup = (await seedRecordedWslMove()).cleanup
    const ref = { repoId: 'repo-1' }

    expect(() =>
      shouldDropWslMoveProjectUpdate(undefined, ref, { isUnread: true, lastActivityAt: 1 })
    ).toThrow(WslMoveProjectFencedError)
    expect(shouldDropWslMoveProjectUpdate(undefined, ref, { lastActivityAt: 1 })).toBe(true)
  })
})
