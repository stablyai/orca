// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StarNagShowPayload } from '../../../../preload/api/onboarding/onboarding-api'

const custom = vi.fn((_render: unknown, _options: unknown) => 'star-toast')
const dismissToast = vi.fn()
vi.mock('sonner', () => ({ toast: { custom, dismiss: dismissToast } }))

// Stands in for the window refusing the recovery reload (for example, unsaved work vetoed it).
const requestReload = vi.fn(async () => 'unload-vetoed' as const)
vi.mock('@/app-shell/startup/lazy-chunk-recovery-reload', () => ({
  requestLazyChunkRecoveryReload: requestReload
}))

let chunkBroken = true
vi.mock('./StarNagToast', () => ({
  get StarNagToast() {
    if (chunkBroken) {
      throw new TypeError('Failed to fetch dynamically imported module: StarNagToast.js')
    }
    return function StarNagToast(): null {
      return null
    }
  }
}))

const { StarNagToastHost } = await import('./StarNagToastHost')
// Cache the module before switching the retry clock to fake timers.
await import('./StarNagToast')

let show: (payload: StarNagShowPayload) => void
const releaseUnshown = vi.fn(async (_promptId: number) => undefined)
const dismiss = vi.fn(async () => undefined)
const later = vi.fn(async () => undefined)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the shell and starNag calls the toast host reads.
  window.api = {
    shell: { openUrl: vi.fn() },
    starNag: {
      onShow: (callback: (payload: StarNagShowPayload) => void) => {
        show = callback
        return () => undefined
      },
      onHide: () => () => undefined,
      releaseUnshown,
      dismiss,
      later
    }
  } as unknown as Window['api']
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('hands an unshown prompt back after retries and a refused reload, and a later prompt shows', async () => {
  render(<StarNagToastHost />)

  show({ mode: 'gh', surface: 'toast', promptId: 1 })
  await vi.advanceTimersByTimeAsync(250)
  await vi.advanceTimersByTimeAsync(500)
  expect(releaseUnshown).toHaveBeenCalledWith(1)
  // Retries ran out, the reload was asked for and refused, and no toast was issued.
  expect(requestReload).toHaveBeenCalledTimes(1)
  expect(custom).not.toHaveBeenCalled()
  // Not the person's answer: no dismissal or "later" cooldown.
  expect(dismiss).not.toHaveBeenCalled()
  expect(later).not.toHaveBeenCalled()

  chunkBroken = false
  show({ mode: 'gh', surface: 'toast', promptId: 2 })
  await vi.advanceTimersByTimeAsync(0)
  expect(custom).toHaveBeenCalledTimes(1)
  expect(releaseUnshown).toHaveBeenCalledTimes(1)
})
