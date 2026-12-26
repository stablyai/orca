import { expect, it } from 'vitest'
import { beginPendingTab, waitForEntityOpen } from './layout-owner-pending-tabs'

it('keeps late browser open refusals separate from other opens', async () => {
  const first = beginPendingTab('tab-1', 'floating', 'browser-1', { kind: 'open' })
  const second = beginPendingTab('tab-2', 'floating', 'browser-2', { kind: 'open' })
  const firstOpen = waitForEntityOpen('floating', 'browser-1')
  const secondOpen = waitForEntityOpen('floating', 'browser-2')

  second('tab-2')
  first(null)

  await expect(firstOpen).resolves.toBe(false)
  await expect(secondOpen).resolves.toBe(true)
  await expect(waitForEntityOpen('floating', 'local-draw')).resolves.toBe(true)
})
