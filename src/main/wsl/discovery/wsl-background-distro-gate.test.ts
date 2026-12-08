import { describe, expect, it } from 'vitest'
import { settledWslRunningReadAnchor } from './wsl-background-distro-gate'

describe('settledWslRunningReadAnchor', () => {
  // An epoch-ms anchor on the performance.now() clock once spun a 1 ms timer loop forever.
  it('returns at once for an anchor from the wrong clock', async () => {
    const anchor = await settledWslRunningReadAnchor('Ubuntu', Date.now())
    expect(anchor).toBeLessThanOrEqual(performance.now())
  }, 2_000)
})
