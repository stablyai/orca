import { expect, it } from 'vitest'
import type { ProviderTimelineStream } from './provider-timeline-text-stream'
import { ProviderTimelineWindowReads } from './provider-timeline-window-reads'

function stream(itemId: string): ProviderTimelineStream {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the live read uses only these fields.
  return {
    id: itemId,
    channel: 'assistant',
    closing: false,
    stoppedIn: null,
    committed: { epoch: 'epoch-1', placement: { itemId, revision: 1, sequence: 1, observedAt: 1 } }
  } as unknown as ProviderTimelineStream
}

// Perf contract (#52899): shown and hidden viewer groups of one chat each read the provider
// timeline in a publication window; the source ignores `shown`, so each stream is read once.
it('reads each stream once per window for any number of viewer groups', async () => {
  const streams = [stream('reply'), stream('thought')]
  const text = new Map([
    ['reply', 'The reply'],
    ['thought', 'A thought']
  ])
  let snapshots = 0
  const reads = new ProviderTimelineWindowReads((id) => {
    snapshots += 1
    return { text: text.get(id)! }
  })
  const groups = Array.from({ length: 10 }, (_, index) =>
    index % 2 === 0 ? undefined : (itemId: string) => itemId !== 'thought'
  )

  const delivered = groups.map((takes) =>
    reads.read(streams, 'epoch-1', takes).map((item) => item.itemId)
  )
  expect(snapshots).toBe(2)
  expect(delivered[0]).toEqual(['reply', 'thought'])
  expect(delivered[1]).toEqual(['reply'])

  // The next window reads the grown text.
  await Promise.resolve()
  text.set('reply', 'The reply grew')
  const [reply] = reads.read(streams, 'epoch-1')
  expect(snapshots).toBe(4)
  expect(reply).toMatchObject({ body: { blocks: [{ text: 'The reply grew' }] } })

  // A row no group takes is never read.
  await Promise.resolve()
  reads.read(streams, 'epoch-1', () => false)
  expect(snapshots).toBe(4)
})
