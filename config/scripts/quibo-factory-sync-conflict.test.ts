import { expect, it } from 'vitest'
import { OUTRUN_REASON } from '../../src/packages/quibo-engine/src/sync/dropped-result'
import { isSyncConflict } from '../../src/packages/quibo/src/bridge/engine-reader'

// The app knows a lost claim only by the engine's reason text, so a reworded reason hides the flag.
it("recognises the engine's lost-claim hold, and only that hold", () => {
  expect(isSyncConflict({ status: 'needs-owner', reason: OUTRUN_REASON })).toBe(true)
  expect(isSyncConflict({ status: 'needs-owner', reason: 'Waiting for the pinned machine' })).toBe(
    false
  )
  expect(isSyncConflict({ status: 'done', reason: OUTRUN_REASON })).toBe(false)
})
