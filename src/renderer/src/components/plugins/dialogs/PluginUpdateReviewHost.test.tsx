// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from 'sonner'
import type { PluginUpdateReviewNotice } from '../../../../../shared/plugins/catalog/plugin-update-policy'
import {
  announcePluginUpdateReviews,
  resolvePluginUpdateReviews,
  usePluginUpdateReviewNoticesStore
} from '@/store/plugins/updates/plugin-update-review-toast'
import { PluginUpdateReviewHost } from './PluginUpdateReviewHost'

// Main marks a notice told once it hands it over, so a dropped toast is an update the user never sees.
const notice = (name: string, version: string): PluginUpdateReviewNotice => ({
  pluginKey: `acme/${name}`,
  name,
  publisher: 'acme',
  version,
  reason: 'access'
})
const FIRST = notice('alpha', '2.0.0')
const SECOND = notice('beta', '3.0.0')
const shown = (n: PluginUpdateReviewNotice): Element | null =>
  document.querySelector(`[data-plugin-update-toast="${n.pluginKey}"]`)

// Why async steps: the toast body is lazy and sonner's removal hops frame → render → effect → timer.
async function elapse(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 4) {
    await act(() => vi.advanceTimersByTimeAsync(Math.min(4, left)))
  }
}

// Why: the toast body is a lazy chunk; load it on real timers so the fake clock only drives sonner.
beforeAll(async () => {
  await import('../review/PluginUpdateReviewToast')
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  )
  vi.stubGlobal('api', {
    plugins: {
      list: async () => [],
      previewMarketplaceUpdate: async () => {
        throw new Error('offline')
      },
      getInstalledManifest: async () => null
    },
    updater: { getVersion: async () => '1.0.0' }
  })
  render(
    <>
      <Toaster />
      <PluginUpdateReviewHost />
    </>
  )
})
afterEach(async () => {
  act(() => usePluginUpdateReviewNoticesStore.setState({ notices: [] }))
  act(() => toast.dismiss())
  await elapse(1000)
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('plugin-update-review toast reissued during its dismissal', () => {
  it.each([0, 20, 100, 250])(
    'shows an update announced %ims after the previous one was handled',
    async (gap) => {
      act(() => announcePluginUpdateReviews([FIRST]))
      await elapse(500)
      expect(shown(FIRST)).not.toBeNull()

      // Handling the shown notice empties the store, so the host dismisses its fixed-id toast.
      act(() => {
        resolvePluginUpdateReviews([FIRST])
        if (gap === 0) {
          announcePluginUpdateReviews([SECOND])
        }
      })
      if (gap > 0) {
        await elapse(gap)
        act(() => announcePluginUpdateReviews([SECOND]))
      }
      await elapse(1000)

      expect(shown(SECOND)).not.toBeNull()
      // The first toast's dismissal must not settle the update the user hasn't seen.
      expect(usePluginUpdateReviewNoticesStore.getState().notices).toEqual([SECOND])
    }
  )
})
