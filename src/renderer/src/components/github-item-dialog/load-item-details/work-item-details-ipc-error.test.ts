import { describe, expect, it } from 'vitest'
import { settleWorkItemDetailsFetch } from './work-item-details-fetch-settle'
import { touchWorkItemDetailsCache, workItemDetailsCache } from './work-item-details-cache'

describe('work item details IPC failure', () => {
  it('keeps the load reason without Electron’s invoke wrapper', async () => {
    const inflight = Promise.reject(
      new Error("Error invoking remote method 'gh:workItemDetails': Error: gh auth expired")
    )
    touchWorkItemDetailsCache('ipc-unwrap-details', {
      details: null,
      fetchedAt: 0,
      pending: inflight
    })

    const settled = await settleWorkItemDetailsFetch({
      detailsCacheKey: 'ipc-unwrap-details',
      inflight
    })

    expect(settled).toMatchObject({ status: 'failed', error: 'gh auth expired' })
    expect(workItemDetailsCache.get('ipc-unwrap-details')?.error).toBe('gh auth expired')
  })
})
