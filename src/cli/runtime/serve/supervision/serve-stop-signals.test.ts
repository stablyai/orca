import { mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestServeStop, watchServeStopRequest } from './serve-stop-signals'

describe('watchServeStopRequest', () => {
  let userDataPath = ''
  let tick = (): void => {}
  const watch = (onStop: () => void): void => {
    watchServeStopRequest(userDataPath, onStop, (callback) => {
      tick = callback
      return () => {}
    })
  }
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-stop-request-'))
  })
  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('ignores a request nobody is still waiting on', () => {
    requestServeStop(userDataPath)
    const longAgo = new Date('2026-01-01T00:00:00Z')
    utimesSync(join(userDataPath, 'serve-service', 'stop-request'), longAgo, longAgo)
    const onStop = vi.fn()
    watch(onStop)
    tick()
    expect(onStop).not.toHaveBeenCalled()
  })

  it('keeps a request made while the supervisor was still starting', () => {
    requestServeStop(userDataPath)
    const onStop = vi.fn()
    watch(onStop)
    tick()
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('stops once on a request made after it started', () => {
    const onStop = vi.fn()
    watch(onStop)
    requestServeStop(userDataPath)
    tick()
    requestServeStop(userDataPath)
    tick()
    expect(onStop).toHaveBeenCalledTimes(1)
  })
})
