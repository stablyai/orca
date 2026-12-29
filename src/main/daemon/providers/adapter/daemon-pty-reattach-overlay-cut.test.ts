import '../../pty-subprocess/testing/mock-descendant-sweep'
import { expect, it, vi } from 'vitest'
import { providerSnapshotLead } from '../../../runtime/terminal/output/provider-sequence-reconciliation'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-reattach-overlay-cut-')

it('cuts the live stream where the painted reattach snapshot ends, so no byte shows twice', async () => {
  const { adapter } = harness
  const before = 'BEFORE_ATTACH\r\n'
  const during = 'LINE_DURING_OVERLAY\r\n'
  const { id } = await adapter.spawn({ cols: 80, rows: 24, sessionId: 'overlay-cut', cwd: '/tmp' })
  harness.subprocess.emitData(before)
  await vi.waitFor(async () => {
    expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.seq).toBe(before.length)
  })

  let streamed = ''
  const unsubscribe = adapter.onData(({ id: outputId, data }) => {
    if (outputId === id) {
      streamed += data
    }
  })
  // Output lands while the reattach re-snapshots for durable history, after the stream attached.
  const client: { request: (method: string, params?: unknown) => Promise<unknown> } = Reflect.get(
    adapter,
    'client'
  )
  const request = client.request.bind(client)
  let injected = false
  vi.spyOn(client, 'request').mockImplementation(async (method, params) => {
    if (
      !injected &&
      method === 'takePendingOutput' &&
      typeof params === 'object' &&
      params !== null &&
      Reflect.get(params, 'includeSnapshot') === true
    ) {
      injected = true
      harness.subprocess.emitData(during)
    }
    return request(method, params)
  })

  const reattach = await adapter.spawn({ cols: 80, rows: 24, sessionId: id, cwd: '/tmp' })
  await vi.waitFor(() => expect(streamed).toContain(during))
  unsubscribe()

  expect(injected).toBe(true)
  // The line is both painted and streamed live; the cut must cover it so the view drops the live copy.
  expect(reattach.snapshot).toContain('LINE_DURING_OVERLAY')
  const sequence = reattach.providerSequence!
  expect(sequence.value).toBe(before.length)
  expect(sequence.value + providerSnapshotLead(sequence)).toBe(before.length + during.length)
})
