// A deferred registry watch fires no change for a write before its first snapshot, so a reader that
// read before then must hear when it is taken; the watch is shared, so every subscriber must.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { watchRuntimeEnvironmentRegistry } from './runtime-environment-preference'

describe('a shared deferred registry watch', () => {
  const tempDirs: string[] = []
  const stops: (() => void)[] = []
  afterEach(async () => {
    for (const stop of stops.splice(0)) {
      stop()
    }
    await removeTempDirs(tempDirs.splice(0))
  })

  it('tells each subscriber once its first snapshot is taken, one joining later too', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-registry-watch-seed-'))
    tempDirs.push(userDataPath)
    const watch = (onSeeded: () => void): void => {
      stops.push(
        watchRuntimeEnvironmentRegistry(userDataPath, () => {}, 'Seed test', {
          deferInitialBind: true,
          onSeeded
        })
      )
    }
    const first = vi.fn()
    const second = vi.fn()
    watch(first)
    watch(second)
    await vi.waitFor(() => {
      expect(first).toHaveBeenCalledTimes(1)
      expect(second).toHaveBeenCalledTimes(1)
    })
    const late = vi.fn()
    watch(late)
    await vi.waitFor(() => expect(late).toHaveBeenCalledTimes(1))
    expect(first).toHaveBeenCalledTimes(1)
  })

  it('does not tell a late subscriber that left in the same tick', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-registry-watch-seed-'))
    tempDirs.push(userDataPath)
    const options = (onSeeded: () => void) => ({ deferInitialBind: true, onSeeded })
    const seeded = vi.fn()
    stops.push(
      watchRuntimeEnvironmentRegistry(userDataPath, () => {}, 'Seed test', options(seeded))
    )
    await vi.waitFor(() => expect(seeded).toHaveBeenCalledTimes(1))
    const left = vi.fn()
    watchRuntimeEnvironmentRegistry(userDataPath, () => {}, 'Seed test', options(left))()
    const stayed = vi.fn()
    stops.push(
      watchRuntimeEnvironmentRegistry(userDataPath, () => {}, 'Seed test', options(stayed))
    )
    await vi.waitFor(() => expect(stayed).toHaveBeenCalledTimes(1))
    expect(left).not.toHaveBeenCalled()
  })
})
