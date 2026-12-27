import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, expect, it, vi } from 'vitest'
import { completePaneAdoption } from '../../../ipc/pty/pane/complete-pane-adoption'
import { clearProviderPtyState } from '../../../ipc/pty/provider/state-cleanup'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'
import { CheckpointAdmission } from './daemon-checkpoint-admission'

const harness = registerDaemonPtyAdapterHarness('orca-concurrent-deep-restores-')

afterEach(() => vi.useRealTimers())

const ids = Array.from({ length: 8 }, (_, index) => `deep-${index}`)

it.each([
  ['main already attached', true],
  ['main never attached', false]
])('shows a line printed while eight panes reopen exactly once: %s', async (_, attachedBefore) => {
  const printers: ((data: string) => void)[] = []
  for (const id of ids) {
    await harness.adapter.spawn({ cols: 80, rows: 24, sessionId: id, cwd: '/tmp' })
    printers.push(harness.subprocess.emitData)
    for (let line = 1; line <= 2_000; line++) {
      harness.subprocess.emitData(`${id} line ${line}.\r\n`)
    }
  }
  await harness.adapter.disconnectOnly()

  const adapter = new DaemonPtyAdapter(harness.options)
  const runtime = new OrcaRuntimeService()
  const live = new Map<string, { data: string; seq: number }[]>(ids.map((id) => [id, []]))
  adapter.onData(({ id, data }) => {
    live.get(id)!.push({ data, seq: runtime.parts.ingestion.onPtyData(id, data, Date.now()) })
  })
  try {
    if (attachedBefore) {
      for (const id of ids) {
        const { providerSequence } = await adapter.attach(id)
        runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(id, providerSequence!, 0)
      }
    }
    const client: { request: (method: string, params?: unknown) => Promise<unknown> } = Reflect.get(
      adapter,
      'client'
    )
    const request = client.request.bind(client)
    let attached = 0
    vi.spyOn(client, 'request').mockImplementation(async (method, params) => {
      if (method === 'takePendingOutput') {
        await printed.promise
      }
      const reply = await request(method, params)
      attached += method === 'createOrAttach' ? 1 : 0
      return reply
    })
    const printed = Promise.withResolvers<void>()
    const adopting = ids.map((ptyId, index) =>
      completePaneAdoption({
        runtime,
        store: undefined,
        provider: adapter,
        connectionId: null,
        spawnOptions: { cols: 80, rows: 24 },
        owner: {
          tabId: `tab-${index}`,
          leafId: `11111111-1111-4111-8111-11111111111${index}`,
          ptyId
        },
        worktreeId: 'repo-1::/workspace'
      })
    )
    // Every pane has its first image, the last four hold no slot, and no later image is taken yet.
    await vi.waitFor(() => expect(attached).toBe(ids.length))
    printers.slice(4).forEach((print) => print('printed while waiting.\r\n'))
    await vi.waitFor(() =>
      expect(ids.slice(4).map((id) => live.get(id)!.length)).toEqual([1, 1, 1, 1])
    )
    printed.resolve()
    const results = (await Promise.all(adopting)).map((adopted) => adopted!.result)

    const shown = results.map(({ snapshot, snapshotSeq }, index) => {
      const uncut = live.get(ids[index])!.filter(({ seq }) => seq > (snapshotSeq ?? 0))
      return `${snapshot}${uncut.map(({ data }) => data).join('')}`
    })
    expect(shown.slice(4).map((text) => text.split('printed while waiting.').length - 1)).toEqual([
      1, 1, 1, 1
    ])
    expect(shown.map((text, index) => text.includes(`${ids[index]} line 1.`))).toEqual(
      ids.map((_, index) => attachedBefore || index < 4)
    )
  } finally {
    adapter.dispose()
    for (const id of ids) {
      clearProviderPtyState(id, { exitProven: true })
      await runtime.parts.exits.onPtyExit(id, 0)
    }
  }
})

it('hands freed slots to waiting sessions in order, never past four, and skips one that left', async () => {
  const admission = new CheckpointAdmission()
  const holders = ['a', 'b', 'c', 'd']
  expect(holders.map((id) => admission.tryAdmit(id))).toEqual([true, true, true, true])
  const order: string[] = []
  const waits = ['closed', 'first', 'second'].map((id) =>
    admission.admitWithin(id, 1_000).then((admitted) => order.push(`${id} ${admitted}`))
  )

  await expect(admission.admitWithin('first', 1_000)).resolves.toBe(false)
  admission.stopWaiting('closed')
  admission.release('a')
  expect(admission.tryAdmit('latecomer')).toBe(false)
  admission.release('b')
  await Promise.all(waits)

  expect(order).toEqual(['closed false', 'first true', 'second true'])
  expect(admission.isFull).toBe(true)
  for (const id of ['c', 'd', 'first', 'second']) {
    admission.release(id)
  }
  expect(holders.map((id) => admission.tryAdmit(id))).toEqual([true, true, true, true])
})

it('gives up when no slot opens in time, and later sessions do not wait until one does', async () => {
  vi.useFakeTimers()
  const admission = new CheckpointAdmission()
  for (const id of ['a', 'b', 'c', 'd']) {
    admission.tryAdmit(id)
  }
  const waiting = admission.admitWithin('waiting', 1_000)
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(waiting).resolves.toBe(false)
  await expect(admission.admitWithin('next', 1_000)).resolves.toBe(false)

  admission.release('a')
  await expect(admission.admitWithin('after', 1_000)).resolves.toBe(true)
  const waitingAgain = admission.admitWithin('again', 1_000)
  admission.release('b')
  await expect(waitingAgain).resolves.toBe(true)
})

it('does not let a session being closed start a wait, whichever close ends first', async () => {
  const admission = new CheckpointAdmission()
  for (const id of ['a', 'b', 'c', 'd']) {
    admission.tryAdmit(id)
  }
  const closes = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const closing = closes.map(({ promise }) =>
    admission.closeWithoutWaiting('closed', () => promise)
  )
  await expect(admission.admitWithin('closed', 60_000)).resolves.toBe(false)
  closes[0].resolve()
  await closing[0]
  await expect(admission.admitWithin('closed', 60_000)).resolves.toBe(false)
  closes[1].resolve()
  await closing[1]
  const reopened = admission.admitWithin('closed', 60_000)
  admission.release('a')
  await expect(reopened).resolves.toBe(true)
})
