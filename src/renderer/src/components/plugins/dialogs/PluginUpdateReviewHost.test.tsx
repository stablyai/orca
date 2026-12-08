// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { PluginUpdateReviewToast } from '../review/PluginUpdateReviewToast'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  PluginUpdateReviewNotice,
  PluginUpdateReviewSettlement
} from '../../../../../shared/plugins/catalog/plugin-update-policy'
import {
  announcePluginUpdateReviews,
  usePluginUpdateReviewNoticesStore
} from '@/store/plugins/updates/plugin-update-review-toast'

const custom = vi.fn(
  (_render: (id: string) => ReactNode, _options: unknown) => 'plugin-update-review'
)
const dismissToast = vi.fn()
vi.mock('sonner', () => ({ toast: { custom, dismiss: dismissToast } }))

// Stands in for the window refusing the recovery reload (for example, unsaved work vetoed it).
const requestReload = vi.fn(async () => 'unload-vetoed' as const)
vi.mock('@/app-shell/startup/lazy-chunk-recovery-reload', () => ({
  requestLazyChunkRecoveryReload: requestReload
}))

let chunkBroken = true
vi.mock('../review/PluginUpdateReviewToast', async (importOriginal) => {
  const actual = await importOriginal<{ PluginUpdateReviewToast: typeof PluginUpdateReviewToast }>()
  return {
    get PluginUpdateReviewToast() {
      if (chunkBroken) {
        throw new TypeError(
          'Failed to fetch dynamically imported module: PluginUpdateReviewToast.js'
        )
      }
      return actual.PluginUpdateReviewToast
    }
  }
})

const { PluginUpdateReviewHost } = await import('./PluginUpdateReviewHost')
// Cache the module before switching the retry clock to fake timers.
await import('../review/PluginUpdateReviewToast')

const notice: PluginUpdateReviewNotice = {
  offerId: 1,
  pluginKey: 'demo-publisher.demo-plugin',
  name: 'Demo Plugin',
  publisher: 'demo-publisher',
  version: '2.0.0',
  reason: 'access'
}
const settle = vi.fn(async (_settled: PluginUpdateReviewSettlement) => undefined)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the updater and plugins calls the review host reads.
  window.api = {
    updater: { getVersion: async () => '1.0.0' },
    plugins: {
      settleUpdateReviewNotices: settle,
      list: async () => [],
      previewMarketplaceUpdate: async () => null
    }
  } as unknown as Window['api']
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  usePluginUpdateReviewNoticesStore.setState({ notices: [] })
})

it('hands a notice back when its toast fails to load, then shows and settles it once when offered again', async () => {
  render(<PluginUpdateReviewHost />)

  act(() => announcePluginUpdateReviews([notice]))
  await act(() => vi.advanceTimersByTimeAsync(250))
  await act(() => vi.advanceTimersByTimeAsync(500))
  // Retries ran out and the reload was refused: nothing reached the screen, so main is told so.
  expect(requestReload).toHaveBeenCalledTimes(1)
  expect(custom).not.toHaveBeenCalled()
  expect(settle).toHaveBeenCalledExactlyOnceWith({
    shown: false,
    notices: [{ pluginKey: notice.pluginKey, offerId: 1 }]
  })
  expect(usePluginUpdateReviewNoticesStore.getState().notices).toEqual([])

  // Main offers it again on its next take, and the chunk now loads.
  chunkBroken = false
  act(() => announcePluginUpdateReviews([{ ...notice, offerId: 2 }]))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(custom).toHaveBeenCalledTimes(1)
  expect(settle).toHaveBeenCalledTimes(1)

  const [buildToast] = custom.mock.calls[0]
  const card = buildToast('plugin-update-review')
  const wrapper = (visible: boolean): React.JSX.Element => (
    <li data-sonner-toast="" data-mounted="true" data-visible={visible} data-removed="false">
      {card}
    </li>
  )
  const { rerender } = render(wrapper(false))
  await act(() => vi.advanceTimersByTimeAsync(32))
  expect(settle).toHaveBeenCalledTimes(1)
  rerender(wrapper(true))
  await act(() => vi.advanceTimersByTimeAsync(64))
  expect(settle).toHaveBeenCalledTimes(2)
  expect(settle).toHaveBeenLastCalledWith({
    shown: true,
    notices: [{ pluginKey: notice.pluginKey, offerId: 2 }]
  })
})
