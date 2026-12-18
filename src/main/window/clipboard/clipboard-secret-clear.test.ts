import { describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { createClipboardPublisher } from './clipboard-text-publisher'
import { createSecretClipboardClearer } from './clipboard-secret-clear'

vi.mock('electron', () => ({ app: { isPackaged: false }, clipboard: {} }))

describe('createSecretClipboardClearer', () => {
  it('does not blank a copy that a write queued ahead of the clear put on the clipboard', async () => {
    let clipboardText = 'secret'
    let releaseValidation = (): void => {}
    const validationGate = new Promise<void>((resolve) => (releaseValidation = resolve))
    const publisher = createClipboardPublisher({
      isWayland: () => false,
      helperPath: () => '',
      run: runProcess,
      clearCache: () => {},
      write: (text) => {
        clipboardText = text
      },
      // Holds the device copy in the queue until the clear has been queued behind it.
      validate: async (text) => {
        if (text === 'device copy') {
          await validationGate
        }
        return text
      }
    })
    let fireTimer = (): void => {}
    let markClearQueued = (): void => {}
    const clearQueued = new Promise<void>((resolve) => (markClearQueued = resolve))
    let clearDone: Promise<void> = Promise.resolve()
    const clearSecret = createSecretClipboardClearer<number>({
      readText: async () => clipboardText,
      clear: (stillSecret) => {
        clearDone = publisher.publishText('', 'ordinary', stillSecret)
        markClearQueued()
        return clearDone
      },
      setTimer: (run) => {
        fireTimer = run
        return 1
      },
      clearTimer: () => {}
    })

    clearSecret('secret')
    const deviceCopy = publisher.publishText('device copy', 'ordinary')
    // The timer still reads the secret, so it queues a clear behind the device copy.
    fireTimer()
    await clearQueued
    releaseValidation()
    await deviceCopy
    await clearDone

    expect(clipboardText).toBe('device copy')
  })

  it('retries a clear the full clipboard queue refused while the secret is still there', async () => {
    let clipboardText = 'secret'
    const timers: (() => void)[] = []
    let refuse = true
    const clearSecret = createSecretClipboardClearer<number>({
      readText: async () => clipboardText,
      clear: async () => {
        if (refuse) {
          throw new Error('Too many pending clipboard writes')
        }
        clipboardText = ''
      },
      setTimer: (run) => timers.push(run),
      clearTimer: () => {}
    })

    clearSecret('secret')
    timers[0]?.()
    await vi.waitFor(() => expect(timers).toHaveLength(2))
    refuse = false
    timers[1]?.()

    await vi.waitFor(() => expect(clipboardText).toBe(''))
  })
})
