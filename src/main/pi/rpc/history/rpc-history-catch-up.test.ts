import { randomUUID } from 'node:crypto'
import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi, type TestContext } from 'vitest'
import { JsonlRpcResponseError } from '../../../jsonl-rpc/peer-reply'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  openTestAgentSessionDatabase,
  closeTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { openStructuredAgentSessionConversationJournal } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { record } from '../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { PiRpcSessionAdapter } from '../rpc-session-adapter'
import { catchUpPiSession } from './rpc-history-catch-up'
import { piHistoryEntryIdentity, type PiSessionEntry } from './rpc-history-import'
import { encodePiHistoryClaim, type PiHistoryClaim } from './rpc-history-journal-view'

const entry = (id: string, parentId: string | null, role = 'assistant', stopReason = 'stop') => ({
  id,
  parentId,
  type: 'message',
  timestamp: '2026-12-01T00:00:00.000Z',
  message: { role, content: [{ type: 'text', text: id }], stopReason }
})
const original = [entry('root', null, 'user'), entry('old', 'root')]
const next = [
  {
    type: 'model_change',
    id: 'model',
    parentId: 'old',
    timestamp: '2026-12-01T00:00:01.000Z',
    provider: 'openai',
    modelId: 'gpt-4o'
  },
  entry('prompt', 'model', 'user'),
  entry('reply', 'prompt')
]
const tree = [...original, ...next]

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-history-'))
})
afterAll(async () => {
  await closeTestAgentSessionDatabase(join(root, 'state'))
  await rm(root, { recursive: true, force: true })
})

async function chat({ onTestFinished, task }: TestContext, own = false) {
  const id = randomUUID()
  const sessionFile = join(root, `2026-12-01T00-00-00-000Z_${id}.jsonl`)
  const journalDatabase = await openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const view = (claim?: PiHistoryClaim) =>
    agentSessionConversationView({
      ...record({
        chain: [
          {
            linkId: 'pi',
            origin: own ? 'resumed' : 'adopted',
            mintedAtFence: 1,
            observedAt: 1,
            handle: {
              transport: 'jsonl-rpc',
              agent: 'pi',
              nativeId: sessionFile,
              ...(claim ? { resumeCursor: encodePiHistoryClaim(claim) } : {})
            }
          }
        ]
      }),
      sessionId: task.id,
      provider: 'pi',
      launchDirectory: root,
      accountHome: { variable: 'PI_CODING_AGENT_DIR', path: root }
    })
  const { journal } = (
    await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view(), {
      acquisition: true
    })
  ).session
  onTestFinished(() => journal.close())
  for (const row of original) {
    await journal.appendItem(
      own
        ? { provider: 'orca', clientMessageId: row.id }
        : piHistoryEntryIdentity(sessionFile, row.id),
      {
        kind: 'message',
        role: row.id === 'root' ? 'user' : 'assistant',
        blocks: [{ type: 'text', text: row.id }]
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  const claim = { ...journal.cursor(), entry: 'old' }
  const adapter = new PiRpcSessionAdapter({
    logger,
    onLifecycle: () => {},
    onSettled: () => {},
    resolveLaunch: async () => {
      throw new Error('unexpected launch')
    }
  })
  const write = (rows: readonly PiSessionEntry[] = tree) =>
    writeFile(
      sessionFile,
      `${[{ type: 'session', version: 3, cwd: root, id }, ...rows]
        .map((row) => JSON.stringify(row))
        .join('\n')}\n`
    )
  await write()
  const input = { record: view(own ? claim : undefined), journal, logger }
  const rpc = (entries = tree, boundary: PiHistoryClaim | null = null) =>
    catchUpPiSession({
      connection: {
        request: async (command, params) => {
          const since = params?.since
          const index = entries.findIndex((row) => row.id === since)
          if (since !== undefined && index === -1) {
            throw new JsonlRpcResponseError(command, 'Entry not found')
          }
          return { entries: entries.slice(index + 1), leafId: entries.at(-1)?.id }
        }
      },
      sessionFile,
      sessionId: input.record.sessionId,
      lineage: new Set([sessionFile]),
      claim: boundary,
      sink: createAtRestHistorySink(journal, 1),
      signal: new AbortController().signal,
      assertCurrent: () => {},
      logger
    })
  const rows = async () => {
    const { result } = await journal.history({ direction: 'tail' })
    if (!result.ok) {
      throw new Error('history failed')
    }
    return result.page.items.map(({ body }) => (body.kind === 'message' ? body.blocks[0] : body))
  }
  return {
    sessionFile,
    input,
    adapter,
    claim,
    view,
    write,
    rpc,
    rows,
    refresh: () => adapter.reconcileAtRestHistory(input)
  }
}

const text = (value: string) => ({ type: 'text', text: value })
const outside = { kind: 'status', presentation: 'continued-outside' }
const rewoundStatus = { kind: 'status', presentation: 'continued-outside-rewound' }
const initial = [text('root'), text('old')]
const continued = [...initial, outside, text('prompt'), text('reply')]
const branch = [...original, entry('branch', 'root')]
const returned = [...branch, ...next]
const rewound = [...initial, rewoundStatus, text('branch')]
const returnedRows = [...rewound, rewoundStatus, text('prompt'), text('reply')]

async function rewoundChat(ctx: TestContext) {
  const c = await chat(ctx, true)
  await c.write(branch)
  await c.refresh()
  return c
}

it('resumes from imported Pi rows without a prior claim or duplicating old turns', async (ctx) => {
  const c = await chat(ctx)
  expect(await c.rpc()).toMatchObject({ current: true, claim: { entry: 'reply' } })
  await c.rpc()
  expect(await c.rows()).toMatchObject(continued)
  await c.write([...tree, entry('branch', 'old')])
  await c.refresh()
  expect(await c.rows()).toMatchObject([...continued, rewoundStatus, text('branch')])
})

it('recognizes a rewind from the adopted leaf and follows only the active path', async (ctx) => {
  const c = await chat(ctx)
  await c.rpc([...tree, entry('branch', 'root')])
  expect(await c.rows()).toMatchObject(rewound)
})

it('requires a claim covering own work even after adoption', async (ctx) => {
  const c = await chat(ctx)
  await c.input.journal.appendItem(
    { provider: 'orca', clientMessageId: 'native' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'native' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const expected = [...initial, text('native')]
  await c.rpc()
  await c.rpc(tree, c.claim)
  expect(await c.rows()).toMatchObject(expected)
  for (const record of [c.view(), c.view(c.claim)]) {
    await c.adapter.reconcileAtRestHistory({ ...c.input, record })
  }
  expect(await c.rows()).toMatchObject(expected)
})

it('keeps incomplete adopted turns dirty until a final reply lands', async (ctx) => {
  const c = await chat(ctx)
  await appendFile(c.sessionFile, '{"type":"message"')
  await c.refresh()
  expect(await c.rows()).toMatchObject(initial)
  for (const rows of [
    tree.slice(0, -1),
    [...tree.slice(0, -1), entry('call', 'prompt', 'assistant', 'toolUse')]
  ]) {
    await c.write(rows)
    await c.refresh()
    expect(await c.rows()).toMatchObject(initial)
  }
  await c.write()
  await c.refresh()
  await c.refresh()
  expect(await c.rows()).toMatchObject(continued)
})

it('does not claim a replacement tree missing the adopted anchor', async (ctx) => {
  const c = await chat(ctx)
  expect(await c.rpc([entry('replacement', null)])).toEqual({ claim: null, current: false })
  expect(await c.rows()).toMatchObject(initial)
})

it('recognizes a sibling branch after importing a continuation of a stopped chat', async (ctx) => {
  const c = await chat(ctx, true)
  await c.refresh()
  expect(await c.rows()).toMatchObject(continued)
  await c.write([...tree, entry('sibling', 'old')])
  await c.refresh()
  expect(await c.rows()).toMatchObject([...continued, rewoundStatus, text('sibling')])
})

it('marks only the first import as rewound when a stopped chat continues on the new branch', async (ctx) => {
  const c = await rewoundChat(ctx)
  await c.write([...branch, entry('later', 'branch')])
  await c.refresh()
  expect(await c.rows()).toMatchObject([...rewound, outside, text('later')])
})

it('forgets the missing-file cooldown when a stopped chat closes', async (ctx) => {
  const c = await chat(ctx, true)
  await rm(c.sessionFile)
  await c.refresh()
  await c.write()
  await c.refresh()
  expect(await c.rows()).toMatchObject(initial)
  c.adapter.forgetAtRestHistory(c.input.record.sessionId)
  await c.refresh()
  expect(await c.rows()).toMatchObject(continued)
})

it('cancels an import when the signal aborts during planning', async (ctx) => {
  const c = await chat(ctx)
  const controller = new AbortController()
  const reads = c.input.journal.reads
  const saved = reads.savedItemIds.bind(reads)
  vi.spyOn(reads, 'savedItemIds').mockImplementationOnce(async (keys) => {
    const result = await saved(keys)
    controller.abort()
    return result
  })
  await c.adapter.reconcileAtRestHistory({ ...c.input, signal: controller.signal })
  expect(controller.signal.aborted).toBe(true)
  expect(await c.rows()).toMatchObject(initial)
  await c.refresh()
  expect(await c.rows()).toMatchObject(continued)
})

it('imports only new messages when returning to the native branch at rest', async (ctx) => {
  const c = await rewoundChat(ctx)
  await c.write(returned)
  await c.refresh()
  expect(await c.rows()).toMatchObject(returnedRows)
})

it('imports only new messages when RPC reopens on the native branch', async (ctx) => {
  const c = await rewoundChat(ctx)
  await c.rpc(returned, c.claim)
  expect(await c.rows()).toMatchObject(returnedRows)
})

it('rejects a continuation of an imported branch if the native claim is missing', async (ctx) => {
  const c = await rewoundChat(ctx)
  const replacement = [
    entry('root', null, 'user'),
    entry('branch', 'root'),
    entry('replacement', 'branch')
  ]
  await c.write(replacement)
  await c.refresh()
  expect(await c.rows()).toMatchObject(rewound)
  expect(await c.rpc(replacement, c.claim)).toEqual({ claim: c.claim, current: false })
  expect(await c.rows()).toMatchObject(rewound)
})

it('preserves the previous RPC claim when the native branch is absent', async (ctx) => {
  const c = await chat(ctx, true)
  expect(await c.rpc([entry('replacement', null)], c.claim)).toEqual({
    claim: c.claim,
    current: false
  })
  expect(await c.rows()).toMatchObject(initial)
})

it('resumes a large backlog at a completed turn when the file changes between settlements', async (ctx) => {
  const c = await chat(ctx)
  const backlog = Array.from({ length: 520 }, (_, i) => [
    entry(`q${i}`, i ? `a${i - 1}` : 'old', 'user'),
    entry(`a${i}`, `q${i}`)
  ]).flat()
  await c.write([...original, ...backlog])
  const { journal } = c.input
  const append = journal.appendSteps.bind(journal)
  vi.spyOn(journal, 'appendSteps').mockImplementationOnce(async (...args) => {
    const result = await append(...args)
    await appendFile(c.sessionFile, `${JSON.stringify(entry('last', 'a519'))}\n`)
    return result
  })
  await c.refresh()
  const { accounted } = await journal.reads.piHistory(new Set([c.sessionFile]))
  expect([...accounted].slice(2, 5)).toEqual(['continued-outside:q0', 'q0', 'a0'])
  expect([...accounted].at(-1)).toMatch(/^a\d+$/)
  expect(accounted.has('a519')).toBe(false)
  await c.refresh()
  expect((await c.rows()).slice(-3)).toEqual([text('q519'), text('a519'), text('last')])
})

it('settles standalone summaries across batches without waiting for an assistant', async (ctx) => {
  const c = await chat(ctx)
  const summaries = Array.from({ length: 1050 }, (_, i) => ({
    type: 'branch_summary',
    id: `s${i}`,
    parentId: i ? `s${i - 1}` : 'old',
    timestamp: '2026-12-01T00:00:00.000Z',
    summary: `summary ${i}`
  }))
  await c.write([...original, ...summaries])
  await c.refresh()
  expect((await c.rows()).at(-1)).toEqual(text('summary 1049'))
})

it('requires a matching workspace path for an adoption without a launch directory', async (ctx) => {
  const c = await chat(ctx)
  const { launchDirectory: _, ...base } = c.input.record
  const refresh = (workspaceId: string) =>
    c.adapter.reconcileAtRestHistory({
      ...c.input,
      record: { ...base, location: { ...base.location, workspaceId } }
    })
  await refresh('unresolved')
  await refresh(composeWorktreeId('repo', join(root, 'other')))
  expect(await c.rows()).toMatchObject(initial)
  await refresh(composeWorktreeId('repo', root))
  expect(await c.rows()).toMatchObject(continued)
})

it('does not cache a stale proof when a replacement extends an already imported prefix', async (ctx) => {
  const c = await chat(ctx)
  await c.write(original)
  const { reads } = c.input.journal
  const runningTurn = reads.runningTurn.bind(reads)
  vi.spyOn(reads, 'runningTurn').mockImplementationOnce(async (...args) => {
    await rename(c.sessionFile, `${c.sessionFile}.old`)
    await c.write()
    return runningTurn(...args)
  })
  await c.refresh()
  expect(await c.rows()).toMatchObject(initial)
  await c.refresh()
  expect(await c.rows()).toMatchObject(continued)
})
