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

it('imports external paginated turns with mirror records and deduplicates against app-server resume', async () => {
  const mirror = f.ev(12, { type: 'message', role: 'user', content: [] }, 'response_item')
  const t1 = f.turn('turn-1', 10, 'In terminal', 'Done in terminal', {
    extra: [mirror, f.ev(14, { type: 'token_count', total_tokens: 123 })]
  })
  const chat = await f.setup({ rows: [...f.BASE, ...t1] })
  await f.sync(chat)
  expect(await f.texts(chat.journal)).toEqual([...INIT, 'In terminal', 'Done in terminal'])
  expect(await f.statuses(chat.journal)).toBe(1)

  const cur = chat.journal.cursor()
  const t0Items = f.msgItems('turn-0', 'Initial prompt', 'Initial reply', 'orca-turn-0')
  const t1Items = f.msgItems('turn-1', 'In terminal', 'Done in terminal')
  expect(
    await resume(chat, [f.resumeTurn('turn-1', 10, t1Items), f.resumeTurn('turn-0', 0, t0Items)])
  ).toBe(true)
  expect(chat.journal.cursor()).toEqual(cur)
  expect(await f.statuses(chat.journal)).toBe(1)
})

it('imports standalone generated images (item_completed and running->completed response_item) and deduplicates on resume', async () => {
  const image = { type: 'image_generation_call', id: 'ig_2', status: 'in_progress' }
  const file = {
    type: 'ImageGeneration',
    id: 'ig_1',
    status: 'completed',
    result: PNG,
    saved_path: '/tmp/cat.png'
  }
  const extra = [
    f.itemEv(12, 'turn-img', file),
    f.ev(12, {
      type: 'item_started',
      turn_id: 'turn-img',
      item: { ...image, type: 'ImageGeneration' }
    }),
    f.ev(13, image, 'response_item'),
    f.ev(14, { ...image, status: 'completed', result: PNG }, 'response_item')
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
    { type: 'imageGeneration', id: 'ig_2', status: 'completed', result: PNG }
  ]
  expect(await resume(chat, [f.resumeTurn('turn-img', 10, resItems)])).toBe(true)
  expect(chat.journal.cursor()).toEqual(cur)
})

it('emits only one outside divider across consecutive external turns and a fresh one after an Orca turn', async () => {
  const chat = await f.setup({ rows: f.EXT })
  const rec = createCodexAtRestHistoryReconciler()
  await f.sync(chat, rec)
  expect(await f.statuses(chat.journal)).toBe(1)

  const r2 = [...f.EXT, ...f.turn('turn-2', 20, 'Ext 2', 'Ext reply 2')]
  await f.writeRows(chat.file, r2)
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toContain('Ext reply 2')
  expect(await f.statuses(chat.journal)).toBe(1)

  await f.appendOrcaTurn(chat.journal, chat.view.sessionId, 'turn-3', 'Orca 3', 'Orca reply 3')
  await f.writeRows(chat.file, [
    ...r2,
    ...f.turn('turn-3', 30, 'Orca 3', 'Orca reply 3', { cid: 'orca-turn-3' }),
    ...f.turn('turn-4', 40, 'Ext 4', 'Ext reply 4')
  ])
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toContain('Ext reply 4')
  expect(await f.statuses(chat.journal)).toBe(2)
})

it('supports compressed .jsonl.zst twin transitions and paginated history_base while excluding parent tail and forks', async () => {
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

  const child = await f.setup()
  const pathOf = (id: string) => child.file.replace(f.THREAD, id)
  const pRows = [
    f.meta(f.PARENT),
    ...f.turn('turn-0', 0, 'Initial prompt', 'Initial reply', { tid: f.PARENT })
  ]
  const pPrefix = f.toJsonl(pRows)
  const tail = f.toJsonl(f.turn('turn-p', 15, 'P', 'Parent leak'), pRows.length)
  const base = {
    thread_id: f.PARENT,
    end_ordinal_exclusive: pRows.length,
    end_byte_offset: Buffer.byteLength(pPrefix)
  }
  await f.writeRows(
    child.file,
    [
      f.meta(f.THREAD, { forked_from_id: f.PARENT, history_base: base }),
      ...f.turn('turn-c', 20, 'C', 'Child reply')
    ],
    { start: pRows.length }
  )
  const forkId = '01a1b0e9-8937-7ba1-87e4-501016bc5f99'
  await f.writeRows(pathOf(forkId), [
    f.meta(forkId, { forked_from_id: f.THREAD }),
    ...f.turn('turn-f', 25, 'F', 'Fork leak', { tid: forkId })
  ])
  await writeFile(pathOf(f.PARENT), pPrefix.replace(f.PARENT, f.THREAD))
  await f.sync(child)
  expect(await f.texts(child.journal)).toEqual(INIT)
  await writeFile(
    pathOf(f.PARENT),
    pPrefix.replace(`"thread_id":"${f.PARENT}"`, `"thread_id":"${f.THREAD}"`)
  )
  await f.sync(child)
  expect(await f.texts(child.journal)).toEqual(INIT)
  await writeFile(pathOf(f.PARENT), pPrefix + tail)
  await f.sync(child)
  const out = await f.texts(child.journal)
  expect(out).toContain('Child reply')
  expect(out).not.toContain('Parent leak')
  expect(out).not.toContain('Fork leak')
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
  const items = [
    ...f.msgItems('turn-1', 'Ext prompt', 'Ext reply'),
    { ...image, type: 'imageGeneration' }
  ]
  expect(await resume(chat, [f.resumeTurn('turn-1', 10, items)])).toBe(true)
  expect(chat.journal.cursor()).toEqual(cur)
})
