import { describe, expect, it } from 'vitest'
import { UPDATING_PHASES } from './server-restart-copy'

describe('UPDATING_PHASES', () => {
  // A staged download waits for its restart; the server is still mid-update, not idle or ready.
  it('counts a downloaded server as still updating', () => {
    expect(UPDATING_PHASES.has('downloaded')).toBe(true)
    expect(UPDATING_PHASES.has('available')).toBe(false)
    expect(UPDATING_PHASES.has('updated')).toBe(false)
  })
})
