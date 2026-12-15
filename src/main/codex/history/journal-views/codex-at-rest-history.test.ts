import { mkdir, rename, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { catchUpCodexThread } from '../../structured/threads/codex-structured-thread-catch-up'
import { createCodexAtRestHistoryReconciler } from './codex-at-rest-history'
import * as f from './codex-at-rest-history.test-fixture'

const PNG = 'iVBORw0KGgo='
const INITIAL = ['Initial prompt', 'Initial reply']
type Chat = Awaited<ReturnType<typeof f.setupHarness>>
const runInput = ({ view, journal, logger }: Chat) => ({ record: view, journal, logger })
const resume = (chat: Chat, data: Record<string, unknown>[]) =>
  catchUpCodexThread({
    connection: { request: async () => ({ data, nextCursor: null }) },
    threadId: f.TEST_THREAD,
    sessionId: chat.view.sessionId,
    sink: createAtRestHistorySink(chat.journal, chat.view.currentFence),
    logger: chat.logger
  })

afterEach(async () => {
  vi.restoreAllMocks()
  await f.cleanupHarnesses()
})

it('imports external paginated turns with mirror records and deduplicates against app-server resume', async () => {
  const mirror = f.evRow(
    12,
    {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'Continue in terminal' }]
    },
    'response_item'
  )
  const chat = await f.setupHarness({
    rows: [
      ...f.BASE_ROWS,
      ...f.codexTurnRows('turn-1', 10, 'Continue in terminal', 'Completed in terminal', {
        extra: [mirror, f.evRow(14, { type: 'token_count', total_tokens: 123 })]
      })
    ]
  })
  await createCodexAtRestHistoryReconciler().reconcile(runInput(chat))
  expect(await f.readTexts(chat.journal)).toEqual([
    ...INITIAL,
    'Continue in terminal',
    'Completed in terminal'
  ])
  expect(await f.countStatuses(chat.journal)).toBe(1)

  const cursorBefore = chat.journal.cursor()
  const ok = await resume(chat, [
    f.resumeTurn(
      'turn-1',
      10,
      f.msgItems('turn-1', 'Continue in terminal', 'Completed in terminal')
    ),
    f.resumeTurn(
      'turn-0',
      0,
      f.msgItems('turn-0', 'Initial prompt', 'Initial reply', 'orca-turn-0')
    )
  ])
  expect(ok).toBe(true)
  expect(chat.journal.cursor()).toEqual(cursorBefore)
  expect(await f.countStatuses(chat.journal)).toBe(1)
})

it('imports standalone generated images (item_completed and response_item) and deduplicates on resume', async () => {
  const chat = await f.setupHarness({
    sessionId: 'codex-generated-images',
    rows: [
      ...f.BASE_ROWS,
      ...f.codexTurnRows('turn-img', 10, 'Generate a cat', '', {
        extra: [
          f.itemEv(12, 'turn-img', {
            type: 'ImageGeneration',
            id: 'ig_1',
            status: 'completed',
            result: PNG,
            saved_path: '/tmp/cat.png'
          }),
          f.evRow(
            13,
            { type: 'image_generation_call', id: 'ig_2', status: 'completed', result: PNG },
            'response_item'
          )
        ]
      })
    ]
  })
  await createCodexAtRestHistoryReconciler().reconcile(runInput(chat))
  const imgs = (await f.tailItems(chat.journal)).flatMap((m) =>
    m.body.kind === 'message' ? m.body.blocks.filter((b) => b.type === 'image-ref') : []
  )
  expect(imgs).toEqual([
    { type: 'image-ref', path: '/tmp/cat.png' },
    { type: 'image-ref', url: `data:image/png;base64,${PNG}`, alt: 'Generated image' }
  ])
  const cursorBefore = chat.journal.cursor()
  await resume(chat, [
    f.resumeTurn('turn-img', 10, [
      ...f.msgItems('turn-img', 'Generate a cat'),
      { type: 'imageGeneration', id: 'ig_1', status: 'completed', savedPath: '/tmp/cat.png' },
      { type: 'imageGeneration', id: 'ig_2', status: 'completed', result: PNG }
    ])
  ])
  expect(chat.journal.cursor()).toEqual(cursorBefore)
})

it('emits only one outside divider across consecutive external turns and a fresh one after an Orca turn', async () => {
  const rows1 = [...f.BASE_ROWS, ...f.codexTurnRows('turn-1', 10, 'Ext 1', 'Ext reply 1')]
  const chat = await f.setupHarness({ rows: rows1 })
  const reconciler = createCodexAtRestHistoryReconciler()
  await reconciler.reconcile(runInput(chat))
  expect(await f.countStatuses(chat.journal)).toBe(1)

  const rows2 = [...rows1, ...f.codexTurnRows('turn-2', 20, 'Ext 2', 'Ext reply 2')]
  await f.writeRows(chat.transcriptPath, rows2)
  await reconciler.reconcile(runInput(chat))
  expect(await f.readTexts(chat.journal)).toContain('Ext reply 2')
  expect(await f.countStatuses(chat.journal)).toBe(1)

  await f.appendOrcaTurn(chat.journal, chat.view.sessionId, 'turn-3', 'Orca 3', 'Orca reply 3')
  await f.writeRows(chat.transcriptPath, [
    ...rows2,
    ...f.codexTurnRows('turn-3', 30, 'Orca 3', 'Orca reply 3', { clientId: 'orca-turn-3' }),
    ...f.codexTurnRows('turn-4', 40, 'Ext 4', 'Ext reply 4')
  ])
  await reconciler.reconcile(runInput(chat))
  expect(await f.readTexts(chat.journal)).toContain('Ext reply 4')
  expect(await f.countStatuses(chat.journal)).toBe(2)
})

it('supports compressed .jsonl.zst and paginated history_base while excluding parent tail and separate forks', async () => {
  const zst = await f.setupHarness({
    sessionId: 'codex-zst',
    compressed: true,
    rows: [...f.BASE_ROWS, ...f.codexTurnRows('turn-1', 10, 'Zst prompt', 'Zst reply')]
  })
  await createCodexAtRestHistoryReconciler().reconcile(runInput(zst))
  expect(await f.readTexts(zst.journal)).toContain('Zst reply')

  const child = await f.setupHarness({ sessionId: 'codex-history-base', writeTranscript: false })
  await mkdir(child.dayDir, { recursive: true })
  const rollout = (id: string) => join(child.dayDir, `rollout-2026-12-15T00-00-00-${id}.jsonl`)
  const pRows = [
    f.metaRow(f.TEST_PARENT),
    ...f.codexTurnRows('turn-0', 0, 'Initial prompt', 'Initial reply', { threadId: f.TEST_PARENT })
  ]
  const pPrefix = f.serializeRows(pRows)
  await writeFile(
    rollout(f.TEST_PARENT),
    pPrefix + f.serializeRows(f.codexTurnRows('turn-p', 15, 'P', 'Parent leak'), pRows.length)
  )
  const base = {
    thread_id: f.TEST_PARENT,
    end_ordinal_exclusive: pRows.length,
    end_byte_offset: Buffer.byteLength(pPrefix)
  }
  await f.writeRows(
    child.transcriptPath,
    [
      f.metaRow(f.TEST_THREAD, { forked_from_id: f.TEST_PARENT, history_base: base }),
      ...f.codexTurnRows('turn-child', 20, 'Child', 'Child reply')
    ],
    { start: pRows.length }
  )
  const forkId = '01a1b0e9-8937-7ba1-87e4-501016bc5f99'
  await f.writeRows(rollout(forkId), [
    f.metaRow(forkId, { forked_from_id: f.TEST_THREAD }),
    ...f.codexTurnRows('turn-fork', 25, 'Fork', 'Fork leak', { threadId: forkId })
  ])
  await createCodexAtRestHistoryReconciler().reconcile(runInput(child))
  const texts = await f.readTexts(child.journal)
  expect(texts).toContain('Child reply')
  expect(texts).not.toContain('Parent leak')
  expect(texts).not.toContain('Fork leak')
})

it('declines incomplete turns, partial JSONL, rollbacks, foreign metadata, and syncs once valid', async () => {
  const chat = await f.setupHarness()
  const reconciler = createCodexAtRestHistoryReconciler()
  for (const payload of [
    [...f.BASE_ROWS, ...f.codexTurnRows('turn-1', 10, 'Running', 'Halfway', { complete: false })],
    `${f.serializeRows(f.BASE_ROWS)}{"type":"event_msg"`,
    [
      ...f.BASE_ROWS,
      ...f.codexTurnRows('turn-1', 10, 'Rolled', 'Rolled reply'),
      f.evRow(18, { type: 'thread_rolled_back', num_turns: 1 })
    ],
    [
      f.metaRow('01a1b0ff-0000-7000-8000-000000000000'),
      ...f.codexTurnRows('turn-1', 10, 'Foreign', 'Foreign leak')
    ]
  ]) {
    await (typeof payload === 'string'
      ? writeFile(chat.transcriptPath, payload)
      : f.writeRows(chat.transcriptPath, payload))
    await reconciler.reconcile(runInput(chat))
    expect(await f.readTexts(chat.journal)).toEqual(INITIAL)
  }
  await f.writeRows(chat.transcriptPath, [
    ...f.BASE_ROWS,
    ...f.codexTurnRows('turn-1', 10, 'Finished', 'Finished reply')
  ])
  await reconciler.reconcile(runInput(chat))
  expect(await f.readTexts(chat.journal)).toContain('Finished reply')
})

it('declines truncated, inode-replaced, and rewound files; guards running turns, rewind forks, and retries transient failures', async () => {
  const chat = await f.setupHarness()
  const reconciler = createCodexAtRestHistoryReconciler()
  await reconciler.reconcile(runInput(chat))

  await f.writeRows(chat.transcriptPath, [f.metaRow()])
  await utimes(chat.transcriptPath, new Date(f.TEST_NOW + 50_000), new Date(f.TEST_NOW + 50_000))
  await reconciler.reconcile(runInput(chat))
  const extRows = [...f.BASE_ROWS, ...f.codexTurnRows('turn-1', 10, 'Ext', 'Ext reply')]
  const replacement = join(chat.root, 'replacement.jsonl')
  await f.writeRows(replacement, extRows)
  await rename(replacement, chat.transcriptPath)
  await reconciler.reconcile(runInput(chat))
  reconciler.forget(chat.view.sessionId)
  await f.writeRows(chat.transcriptPath, [
    f.metaRow(),
    ...f.codexTurnRows('turn-rw', 10, 'No anchor', 'No reply')
  ])
  await reconciler.reconcile(runInput(chat))
  expect(await f.readTexts(chat.journal)).toEqual(INITIAL)

  const running = await f.setupHarness({
    sessionId: 'codex-running',
    withRunningTurn: true,
    rows: extRows
  })
  await reconciler.reconcile(runInput(running))
  expect(readAgentJournalTurn((await running.journal.reads.runningTurn())?.item.body)?.state).toBe(
    'running'
  )

  const pendingFork = await f.setupHarness({
    sessionId: 'codex-pending-rewind',
    rewind: {
      operationId: 'rw-1',
      callerKey: 'c-1',
      itemId: 'i-1',
      expectedEpoch: 'e-1',
      phase: 'completed',
      providerFork: {
        sessionId: 'f',
        sourceSessionId: f.TEST_THREAD,
        replacesSessionId: f.TEST_THREAD
      }
    },
    rows: extRows
  })
  await reconciler.reconcile(runInput(pendingFork))
  expect(await f.readTexts(pendingFork.journal)).toEqual(INITIAL)

  const transient = await f.setupHarness({ sessionId: 'codex-retry', rows: extRows })
  const spy = vi.spyOn(transient.journal, 'appendSteps').mockRejectedValueOnce(new Error('busy'))
  await reconciler.reconcile(runInput(transient))
  expect(await f.readTexts(transient.journal)).toEqual(INITIAL)
  spy.mockRestore()
  await reconciler.reconcile(runInput(transient))
  expect(await f.readTexts(transient.journal)).toContain('Ext reply')
})
