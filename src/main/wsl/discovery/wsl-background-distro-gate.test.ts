import { afterEach, describe, expect, it, vi } from 'vitest'
import { settledWslRunningReadAnchor, WSL_STOP_SETTLE_MS } from './wsl-background-distro-gate'
import { EXIT_SETTLE_MS } from '../orcad/wsl-orcad-liveness-evidence'

describe('settledWslRunningReadAnchor', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // An epoch-ms anchor on the performance.now() clock once spun a 1 ms timer loop forever.
  it('waits no longer than a settle window for an anchor from the wrong clock', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance', 'Date'] })
    let settled = false
    void settledWslRunningReadAnchor('Ubuntu', Date.now()).then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(WSL_STOP_SETTLE_MS + 1)
    expect(settled).toBe(true)
  })

  // A liveness read after an exit legitimately asks for a start inside the coming settle window.
  it('still waits for a near-future anchor within the settle window', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
    let settled = false
    void settledWslRunningReadAnchor('Ubuntu', performance.now() + 100).then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(60)
    expect(settled).toBe(true)
  })

  // Liveness anchors a read at exit + EXIT_SETTLE_MS; a larger window would be clamped short silently.
  it('allows a settle window as long as the orcad liveness one', () => {
    expect(EXIT_SETTLE_MS).toBeLessThanOrEqual(WSL_STOP_SETTLE_MS)
  })
})
