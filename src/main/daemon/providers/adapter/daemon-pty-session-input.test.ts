import '../../pty-subprocess/testing/mock-descendant-sweep'
import { expect, it, vi } from 'vitest'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-input-gap-')

it('delivers acceptance of the missing key after a gap reply', async () => {
  const { adapter } = harness
  const { id, incarnationId } = await adapter.spawn({ sessionId: 'gap', cols: 80, rows: 24 })
  const frame = { shell: incarnationId ?? '', stream: 'owner' }
  const replies: (string | number)[] = []
  for (const [index, seq] of [1, 3, 2, 3].entries()) {
    adapter.writeNumbered(id, 'x', { ...frame, seq, resumed: index >= 2 }, (ack) =>
      replies.push(ack.reason ?? (ack.accepted ? 'accepted' : ack.applied))
    )
  }
  await vi.waitFor(() => expect(replies).toEqual([1, 'gap', 'accepted', 3]))
})
