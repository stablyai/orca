import { expect, it, vi } from 'vitest'
import {
  refreshWslMappedDriveShares,
  subscribeWslMappedDriveShare
} from './wsl-mapped-drive-share-store'

// #75740 broadcast each drive answer to both hooks on every sidebar card.
it('publishes once per affected subscriber only when a share changes', async () => {
  vi.useFakeTimers()
  let share: string | null = 'first'
  vi.stubGlobal('window', {
    api: {
      wslDriveProject: {
        mappedDrives: (letters: string[]) => letters.map((letter) => ({ letter, share }))
      }
    }
  })
  const calls: string[] = []
  const both = (): void => {
    calls.push('both')
  }
  const cleanups = [
    subscribeWslMappedDriveShare(null, () => calls.push('none')),
    subscribeWslMappedDriveShare('C', () => calls.push('system')),
    subscribeWslMappedDriveShare('X', () => calls.push('other')),
    subscribeWslMappedDriveShare('D', both),
    subscribeWslMappedDriveShare('E', both)
  ]
  async function refresh(): Promise<void> {
    refreshWslMappedDriveShares(['D', 'E'], Infinity)
    await vi.runAllTimersAsync()
  }
  try {
    await refresh()
    await refresh()
    expect(calls).toEqual(['both'])
    share = null
    await refresh()
    expect(calls).toEqual(['both', 'both'])
  } finally {
    cleanups.forEach((cleanup) => cleanup())
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
