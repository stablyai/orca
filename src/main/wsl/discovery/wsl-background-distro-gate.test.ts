import { describe, expect, it } from 'vitest'
import { settledWslRunningReadAnchor, WSL_STOP_SETTLE_MS } from './wsl-background-distro-gate'

describe('settledWslRunningReadAnchor', () => {
  // An epoch-ms anchor on the performance.now() clock once spun a 1 ms timer loop forever.
  it('returns at once for an anchor from the wrong clock', async () => {
    const anchor = await settledWslRunningReadAnchor('Ubuntu', Date.now())
    expect(anchor).toBeLessThanOrEqual(performance.now())
  }, 2_000)

  // A liveness read after an exit legitimately asks for a start inside the coming settle window.
  it('still waits for a near-future anchor within the settle window', async () => {
    const wanted = performance.now() + WSL_STOP_SETTLE_MS / 5
    await settledWslRunningReadAnchor('Ubuntu', wanted)
    expect(performance.now()).toBeGreaterThanOrEqual(wanted)
  }, 2_000)
})
