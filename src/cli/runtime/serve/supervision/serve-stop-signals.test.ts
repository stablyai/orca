import { mkdtempSync, rmSync } from 'node:fs'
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

  it('ignores a request left from before the supervisor started', () => {
    requestServeStop(userDataPath)
    const onStop = vi.fn()
    watch(onStop)
    tick()
    expect(onStop).not.toHaveBeenCalled()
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
