import { rename, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { catchUpCodexThread } from '../../structured/threads/codex-structured-thread-catch-up'
import { rolloutTwinPath } from '../rollouts/codex-rollout-compressed-twin'
import { createCodexAtRestHistoryReconciler } from './codex-at-rest-history'
import * as f from './__tests__/codex-at-rest-history-fixture'

const PNG = 'iVBORw0KGgo='
const INIT = ['Initial prompt', 'Initial reply']
const resume = (c: f.Chat, data: Record<string, unknown>[]) =>
  catchUpCodexThread({
    connection: { request: async () => ({ data, nextCursor: null }) },
    threadId: f.THREAD,
    sessionId: c.view.sessionId,
    sink: createAtRestHistorySink(c.journal, c.view.currentFence),
    logger: c.logger
  })

afterEach(async () => {
  vi.restoreAllMocks()
  await f.cleanup()
})

it('accepts exactly 2,000 newline-terminated rows with mirrors and deduplicates on resume', async () => {
  const mirror = f.ev(12, { type: 'message', role: 'user', content: [] }, 'response_item')
  const rows = [...f.EXT, ...Array.from({ length: 2000 - f.EXT.length }, () => mirror)]
  const chat = await f.setup({ rows: [...rows, mirror] })
  await f.sync(chat)
  expect(await f.texts(chat.journal)).toEqual(INIT)
  await f.writeRows(chat.file, rows)
  await f.sync(chat)
  expect(await f.texts(chat.journal)).toEqual([...INIT, 'Ext prompt', 'Ext reply'])
  expect(await f.statuses(chat.journal)).toBe(1)

  const cur = chat.journal.cursor()
  const t0Items = f.msgItems('turn-0', 'Initial prompt', 'Initial reply', 'topo-turn-0')
  const t1Items = f.msgItems('turn-1', 'Ext prompt', 'Ext reply')
  expect(
    await resume(chat, [f.resumeTurn('turn-1', 10, t1Items), f.resumeTurn('turn-0', 0, t0Items)])
  ).toBe(true)
  expect(chat.journal.cursor()).toEqual(cur)
  expect(await f.statuses(chat.journal)).toBe(1)
})

it('imports standalone generated images (item_completed and running->completed response_item) and deduplicates on resume', async () => {
  const image = { type: 'image_generation_call', id: 'ig_2', status: 'in_progress' }
  const done = { status: 'completed', result: PNG }
  const file = { type: 'ImageGeneration', id: 'ig_1', ...done, saved_path: '/tmp/cat.png' }
  const item = { ...image, type: 'ImageGeneration' }
  const extra = [
    f.itemEv(12, 'turn-img', file),
    f.ev(12, { type: 'item_started', turn_id: 'turn-img', item }),
    f.ev(13, image, 'response_item'),
    f.ev(14, { ...image, ...done }, 'response_item')
  ]
  const chat = await f.setup({
    rows: [...f.BASE, ...f.turn('turn-img', 10, 'Draw cat', '', { extra })]
  })
  await f.sync(chat)
  const imgs = (await f.tail(chat.journal)).flatMap((m) =>
    m.body.kind === 'message' ? m.body.blocks.filter((b) => b.type === 'image-ref') : []
  )
  expect(imgs).toEqual([
    { type: 'image-ref', path: '/tmp/cat.png' },
    { type: 'image-ref', url: `data:image/png;base64,${PNG}`, alt: 'Generated image' }
  ])
  const cur = chat.journal.cursor()
  const resItems = [
    ...f.msgItems('turn-img', 'Draw cat'),
    { type: 'imageGeneration', id: 'ig_1', status: 'completed', savedPath: '/tmp/cat.png' },
    { type: 'imageGeneration', id: 'ig_2', ...done }
  ]
  expect(await resume(chat, [f.resumeTurn('turn-img', 10, resItems)])).toBe(true)
  expect(chat.journal.cursor()).toEqual(cur)
})

it('emits only one outside divider across consecutive external turns and a fresh one after an Topo turn', async () => {
  const chat = await f.setup({ rows: f.EXT })
  const rec = createCodexAtRestHistoryReconciler()
  await f.sync(chat, rec)
  expect(await f.statuses(chat.journal)).toBe(1)

  const r2 = [...f.EXT, ...f.turn('turn-2', 20, 'Ext 2', 'Ext reply 2')]
  await f.writeRows(chat.file, r2)
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toContain('Ext reply 2')
  expect(await f.statuses(chat.journal)).toBe(1)

  await f.appendTopoTurn(chat.journal, chat.view.sessionId, 'turn-3', 'Topo 3', 'Topo reply 3')
  await f.writeRows(chat.file, [
    ...r2,
    ...f.turn('turn-3', 30, 'Topo 3', 'Topo reply 3', { cid: 'topo-turn-3' }),
    ...f.turn('turn-4', 40, 'Ext 4', 'Ext reply 4')
  ])
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toContain('Ext reply 4')
  expect(await f.statuses(chat.journal)).toBe(2)
})

it('supports compressed .jsonl.zst twin transitions', async () => {
  const zst = await f.setup({ zst: true, rows: f.EXT })
  const rec = createCodexAtRestHistoryReconciler()
  await f.sync(zst, rec)
  expect(await f.texts(zst.journal)).toContain('Ext reply')
  const plain = rolloutTwinPath(zst.file)
  const zr2 = [...f.EXT, ...f.turn('turn-2', 20, 'Plain', 'Plain twin reply')]
  await f.writeRows(plain, zr2)
  await f.sync(zst, rec)
  expect(await f.texts(zst.journal)).toContain('Plain twin reply')
  await f.writeRows(zst.file, zr2, { zst: true })
  await unlink(plain)
  await f.sync(zst, rec)
  await f.writeRows(plain, [...zr2, ...f.turn('turn-3', 30, 'Reopen', 'After recompress')])
  await unlink(zst.file)
  await f.sync(zst, rec)
  expect(await f.texts(zst.journal)).toContain('After recompress')
})

it('retries a repaired parent after cooldown without importing its tail or forks', async () => {
  let now = 0
  const child = await f.setup()
  const parent = child.file.replace(f.THREAD, f.PARENT)
  const start = f.BASE.length
  const prefix = f.toJsonl(f.BASE).replaceAll(f.THREAD, f.PARENT)
  const history_base = {
    thread_id: f.PARENT,
    end_ordinal_exclusive: start,
    end_byte_offset: Buffer.byteLength(prefix)
  }
  const meta = f.meta(f.THREAD, { forked_from_id: f.PARENT, history_base })
  const rows = [meta, ...f.turn('turn-c', 20, 'C', 'Child reply')]
  const maxRecords = start + rows.length
  const reader = createCodexAtRestHistoryReconciler({ now: () => now, maxRecords })
  await f.writeRows(child.file, rows, { start })
  const forkId = '01a1b0e9-8937-7ba1-87e4-501016bc5f99'
  await f.writeRows(child.file.replace(f.THREAD, forkId), [
    f.meta(forkId, { forked_from_id: f.THREAD }),
    ...f.turn('turn-f', 25, 'F', 'Fork leak', { tid: forkId })
  ])
  for (const bad of [
    prefix.replace(f.PARENT, f.THREAD),
    prefix.replace(`"thread_id":"${f.PARENT}"`, `"thread_id":"${f.THREAD}"`)
  ]) {
    now += 30_000
    await writeFile(parent, bad)
    await f.sync(child, reader)
    expect(await f.texts(child.journal)).toEqual(INIT)
  }
  await writeFile(parent, prefix + f.toJsonl(f.turn('turn-p', 15, 'P', 'Parent leak'), start))
  now += 29_999
  await f.sync(child, reader)
  expect(await f.texts(child.journal)).toEqual(INIT)
  now++
  await f.sync(child, reader)
  expect(await f.texts(child.journal)).toEqual([...INIT, 'C', 'Child reply'])
})

it('declines incomplete turns, partial JSONL, rollbacks, foreign metadata, and syncs once valid', async () => {
  const chat = await f.setup()
  const rec = createCodexAtRestHistoryReconciler()
  for (const p of [
    f.toJsonl(f.EXT.slice(0, -1)),
    `${f.toJsonl(f.BASE)}{"type":"event_msg"`,
    f.toJsonl([...f.EXT, f.ev(18, { type: 'thread_rolled_back', num_turns: 1 })]),
    f.toJsonl(f.EXT).replace(f.THREAD, f.PARENT)
  ]) {
    await writeFile(chat.file, p)
    await f.sync(chat, rec)
    expect(await f.texts(chat.journal)).toEqual(INIT)
  }
  await f.writeRows(chat.file, [...f.BASE, ...f.turn('turn-1', 10, 'Done', 'Finished reply')])
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toContain('Finished reply')
})

it('declines truncated, inode-replaced, rewound, and missing-answer states; guards running turns, rewind forks, and retries transient failures', async () => {
  const chat = await f.setup()
  const rec = createCodexAtRestHistoryReconciler()
  await f.sync(chat, rec)

  await f.writeRows(chat.file, [f.meta()])
  await utimes(chat.file, new Date(f.NOW + 50_000), new Date(f.NOW + 50_000))
  await f.sync(chat, rec)
  const rep = join(chat.root, 'rep.jsonl')
  await f.writeRows(rep, f.EXT)
  await rename(rep, chat.file)
  await f.sync(chat, rec)
  rec.forget(chat.view.sessionId)
  await f.writeRows(chat.file, [f.meta(), ...f.turn('turn-rw', 10, 'No anchor', 'No reply')])
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toEqual(INIT)

  const running = await f.setup({ running: true, rows: f.EXT })
  await f.sync(running, rec)
  const runTurn = (await running.journal.reads.runningTurn())?.item.body
  expect(readAgentJournalTurn(runTurn)?.state).toBe('running')

  const fork = { sessionId: 'f', sourceSessionId: f.THREAD, replacesSessionId: f.THREAD }
  const rw = {
    operationId: 'rw-1',
    callerKey: 'c-1',
    itemId: 'i-1',
    expectedEpoch: 'e-1',
    phase: 'completed' as const,
    providerFork: fork
  }
  const pendingFork = await f.setup({ rewind: rw, rows: f.EXT })
  await f.sync(pendingFork, rec)
  expect(await f.texts(pendingFork.journal)).toEqual(INIT)

  const missingAns = await f.setup({ noAns: true, rows: f.EXT })
  await f.sync(missingAns, rec)
  expect(await f.texts(missingAns.journal)).toEqual(['Initial prompt'])

  const retry = await f.setup({ rows: f.EXT })
  const spy = vi.spyOn(retry.journal, 'appendSteps').mockRejectedValueOnce(new Error('busy'))
  await f.sync(retry, rec)
  expect(await f.texts(retry.journal)).toEqual(INIT)
  spy.mockRestore()
  await f.sync(retry, rec)
  expect(await f.texts(retry.journal)).toContain('Ext reply')
})

it.each([
  f.toJsonl(f.EXT).replace(/^.*u-turn-1.*\n/m, ''),
  f.toJsonl(f.EXT.toSpliced(-3, 1)),
  f.toJsonl(f.EXT).replace('"text":"Ext prompt"', '"text":""'),
  f.toJsonl(f.EXT).replace('"id":', '"session_id":'),
  f.toJsonl(f.EXT.toSpliced(f.BASE.length, 0, f.meta(f.PARENT))),
  f.toJsonl([
    ...f.EXT,
    f.ev(18, { type: 'image_generation_call', id: 'ig', result: PNG }, 'response_item')
  ])
])('declines ambiguous history %#', async (data) => {
  const chat = await f.setup()
  await writeFile(chat.file, data)
  await f.sync(chat)
  expect(await f.texts(chat.journal)).toEqual(INIT)
})

it('adds a late scoped image once across resume', async () => {
  const chat = await f.setup({ rows: f.EXT })
  const rec = createCodexAtRestHistoryReconciler()
  await f.sync(chat, rec)
  const image = { type: 'image_generation_call', id: 'ig', status: 'completed', result: PNG }
  await f.writeRows(chat.file, [
    ...f.EXT,
    f.ev(
      18,
      { ...image, internal_chat_message_metadata_passthrough: { turn_id: 'turn-1' } },
      'response_item'
    )
  ])
  await f.sync(chat, rec)
  expect(JSON.stringify(await f.tail(chat.journal))).toContain('image-ref')
  const cur = chat.journal.cursor()
  const reply = f.msgItems('turn-1', 'Ext prompt', 'Ext reply')
  const items = [...reply, { ...image, type: 'imageGeneration' }]
  expect(await resume(chat, [f.resumeTurn('turn-1', 10, items)])).toBe(true)
  expect(chat.journal.cursor()).toEqual(cur)
})

it('requires a newer unseen completion beyond a valid boundary to retire a live lease', async () => {
  const chat = await f.setup()
  const rec = createCodexAtRestHistoryReconciler()
  const input = {
    record: chat.view,
    journal: chat.journal,
    logger: chat.logger,
    committedAt: f.NOW + 7000
  }
  const stamp = new Date(f.NOW + 30000)
  const late = f.itemEv(18, 'turn-0', {
    type: 'ImageGeneration',
    id: 'late',
    status: 'completed',
    result: PNG
  })
  for (const rows of [
    [...f.BASE, late],
    [...f.BASE, ...f.turn('old', 1, 'Old', 'Old reply')],
    [...f.BASE, ...f.turn('partial', 10, 'Pending', '', { complete: false })],
    [f.meta(f.PARENT), ...f.EXT.slice(1)],
    [...f.EXT, f.ev(20, { type: 'thread_rolled_back', num_turns: 1 })],
    f.EXT.filter((_, i) => i !== f.BASE.length + 2)
  ]) {
    await f.writeRows(chat.file, rows)
    await utimes(chat.file, stamp, stamp)
    expect(await rec.proveAdvance(input)).toBe(false)
  }
  await writeFile(
    chat.file,
    f.toJsonl(f.BASE) + f.toJsonl(f.EXT.slice(f.BASE.length), f.BASE.length + 1)
  )
  await utimes(chat.file, stamp, stamp)
  expect(await rec.proveAdvance(input)).toBe(false)
  await f.writeRows(chat.file, [...f.EXT, late])
  await utimes(chat.file, stamp, stamp)
  expect(await rec.proveAdvance(input)).toBe(true)
  expect(await f.texts(chat.journal)).toEqual(INIT)
})

it.each([false, true])(
  'proves twin growth after cooldown and idle confirmation (plain touched %s)',
  async (touched) => {
    let now = 0
    const rec = createCodexAtRestHistoryReconciler({ now: () => now })
    const chat = await f.setup()
    const input = {
      record: chat.view,
      journal: chat.journal,
      logger: chat.logger,
      committedAt: f.NOW + 7000
    }
    const compressed = rolloutTwinPath(chat.file)
    const time = new Date(f.NOW + 20000)
    await utimes(chat.file, new Date(f.NOW), new Date(f.NOW))
    expect(await rec.proveAdvance(input)).toBe(false)
    await f.writeRows(compressed, f.EXT, { zst: true })
    await utimes(compressed, time, time)
    if (touched) {
      await utimes(chat.file, new Date(f.NOW + 10000), new Date(f.NOW + 10000))
    }
    now += 30000
    expect(await rec.proveAdvance(input)).toBe(true)
    expect(await rec.proveAdvance(input)).toBe(true)
    await unlink(chat.file)
    await f.writeRows(compressed, f.BASE, { zst: true })
    await utimes(compressed, new Date(f.NOW), new Date(f.NOW))
    expect(await rec.proveAdvance(input)).toBe(false)
    await f.writeRows(chat.file, f.EXT)
    await utimes(chat.file, time, time)
    expect(await rec.proveAdvance(input)).toBe(true)
  }
)

it('keeps the lease if the completed suffix cannot fit in one journal transaction', async () => {
  const rows = [
    ...f.BASE,
    ...Array.from({ length: 342 }, (_, i) =>
      f.turn(`outside-${i}`, 10 + i * 10, 'prompt', 'reply')
    ).flat()
  ]
  const chat = await f.setup({ rows })
  await utimes(chat.file, new Date(f.NOW + 4000000), new Date(f.NOW + 4000000))
  const rec = createCodexAtRestHistoryReconciler()
  expect(
    await rec.proveAdvance({
      record: chat.view,
      journal: chat.journal,
      logger: chat.logger,
      committedAt: f.NOW + 7000
    })
  ).toBe(false)
  expect(await f.texts(chat.journal)).toEqual(INIT)
})

it('revokes inherited proof when even a valid child changes during idle confirmation', async () => {
  const chat = await f.setup()
  const start = f.BASE.length
  const prefix = f.toJsonl(f.BASE).replaceAll(f.THREAD, f.PARENT)
  await writeFile(chat.file.replace(f.THREAD, f.PARENT), prefix)
  const history_base = {
    thread_id: f.PARENT,
    end_ordinal_exclusive: start,
    end_byte_offset: Buffer.byteLength(prefix)
  }
  const rows = [
    f.meta(f.THREAD, { forked_from_id: f.PARENT, history_base }),
    ...f.turn('first', 10, 'one', 'first')
  ]
  await f.writeRows(chat.file, rows, { start })
  await utimes(chat.file, new Date(f.NOW + 17000), new Date(f.NOW + 17000))
  const rec = createCodexAtRestHistoryReconciler()
  const onRevalidate = vi.fn<(verify: (signal: AbortSignal) => Promise<boolean>) => void>()
  expect(
    await rec.proveAdvance({
      record: chat.view,
      journal: chat.journal,
      logger: chat.logger,
      committedAt: f.NOW + 7000,
      onRevalidate
    })
  ).toBe(true)
  const verify = onRevalidate.mock.calls[0]![0]
  expect(await verify(new AbortController().signal)).toBe(true)
  await f.writeRows(chat.file, [...rows, ...f.turn('second', 20, 'two', 'second')], { start })
  await utimes(chat.file, new Date(f.NOW + 27000), new Date(f.NOW + 27000))
  expect(await verify(new AbortController().signal)).toBe(false)
})

it('selects the newer compressed rollout even when the cached plain rollout also grew', async () => {
  const chat = await f.setup()
  const input = {
    record: chat.view,
    journal: chat.journal,
    logger: chat.logger,
    committedAt: f.NOW + 7000
  }
  const rec = createCodexAtRestHistoryReconciler()
  await utimes(chat.file, new Date(f.NOW), new Date(f.NOW))
  expect(await rec.proveAdvance(input)).toBe(false)
  await f.writeRows(chat.file, f.EXT)
  await utimes(chat.file, new Date(f.NOW + 17000), new Date(f.NOW + 17000))
  const compressed = rolloutTwinPath(chat.file)
  await f.writeRows(compressed, [...f.EXT, ...f.turn('second', 20, 'two', 'second')], { zst: true })
  await utimes(compressed, new Date(f.NOW + 27000), new Date(f.NOW + 27000))
  const onRevalidate = vi.fn<(verify: (signal: AbortSignal) => Promise<boolean>) => void>()
  expect(await rec.proveAdvance({ ...input, onRevalidate })).toBe(true)
  expect(await onRevalidate.mock.calls[0]![0](new AbortController().signal)).toBe(true)
})
