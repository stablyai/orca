import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NEW_DRIVE_PIN_WAIT_MS,
  newDriveProjectPinSettled,
  trackNewDriveProjectPin
} from './wsl-drive-project-pending-pin'

afterEach(() => {
  vi.useRealTimers()
})

describe('waiting for a new drive project’s lookup', () => {
  it('waits for the lookup, and not at all when none is pending', async () => {
    let finish = (): void => {}
    trackNewDriveProjectPin('r1', new Promise<void>((resolve) => (finish = resolve)))
    let settled = false
    const wait = newDriveProjectPinSettled('r1').then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    finish()
    await wait
    expect(settled).toBe(true)
    await expect(newDriveProjectPinSettled('none')).resolves.toBeUndefined()
  })

  it('stops waiting after the cap even when the lookup never settles', async () => {
    vi.useFakeTimers()
    trackNewDriveProjectPin('stuck', new Promise<void>(() => {}))
    let settled = false
    const wait = newDriveProjectPinSettled('stuck').then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(NEW_DRIVE_PIN_WAIT_MS - 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await wait
    expect(settled).toBe(true)
  })

  it('a failed lookup ends the wait', async () => {
    trackNewDriveProjectPin('failed', Promise.reject(new Error('powershell unavailable')))
    await expect(newDriveProjectPinSettled('failed')).resolves.toBeUndefined()
  })
})
