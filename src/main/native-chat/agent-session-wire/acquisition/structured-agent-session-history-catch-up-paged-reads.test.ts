import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentJournalItemIdentity,
  AgentSessionJournalIdentity
} from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { journalLifecycleItemMutation } from '../../agent-session-journal/writing/journal-lifecycle-mutation'
import { readTestJournalItems } from '../../agent-session-journal/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { JournalSqlReaderPool } from '../../agent-session-journal/journal-sql-reader-pool'
import type { JournalSqlPointRead } from '../../agent-session-journal/journal-sql-point-read-types'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import {
  journaledSubagent,
  subagentJournalItemIdentity
} from '../../agent-session-journal/item-lifecycle/journal-subagent-item'
import {
  createDeferredStructuredAgentSessionEventSink,
  type StructuredAgentSessionEventSink
} from '../journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionHistoryJournal } from '../journal-ingress/structured-agent-session-journal-views'
import {
  recordingStructuredAgentSessionLogger,
  testEventSinkLogging
} from '../host/testing/structured-agent-session-logger.test-fixture'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import {
  StructuredAgentSessionSubagentRows,
  type AgentChildWorkRowView
} from '../observations/structured-agent-session-subagent-rows'
import { catchUpClaudeTranscript } from '../../../claude/transcripts/claude-transcript-catch-up'
import { createCodexHistoryImportPlan } from '../../../codex/history/journal-views/codex-history-import-plan'
import {
  createPiHistoryImportPlan,
  piHistoryEntryIdentity,
  type PiSessionEntry
} from '../../../pi/rpc/history/rpc-history-import'
import {
  createHistoryCatchUpBatch,
  runHistoryCatchUp,
  type HistoryCatchUpContext,
  type HistoryCatchUpJournalView,
  type HistoryCatchUpPlan
} from './structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from './structured-agent-session-history-catch-up-batches'

const SESSION = 'session-paged-catch-up'
const journals = createTrackedJournalOpener({ legacyInputs: true })
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function openJournal() {
  const root = await mkdtemp(join(tmpdir(), 'orca-paged-catch-up-'))
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('claude-session', null)
    } satisfies AgentSessionJournalIdentity,
    stateDirectory: root,
    now: () => 1_700_000_000
  })
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
  deferred.bind({ journal, fence: 1, publish: () => {} })
  cleanups.push(async () => {
    deferred.close()
    await journals.closeAll()
    await rm(root, { recursive: true, force: true })
  })
  return { journal, sink: deferred.sink }
}

/** Every real reader request, with a hook after each named-key page the reader answers. */
function observePages(
  after: (kind: 'history-items' | 'saved-item-ids', page: number) => Promise<void>
) {
  const requests: JournalSqlPointRead['operation'][] = []
  const pages = { 'history-items': 0, 'saved-item-ids': 0 }
  let inside = false
  const point = JournalSqlReaderPool.prototype.point
  vi.spyOn(JournalSqlReaderPool.prototype, 'point').mockImplementation(async function (
    this: JournalSqlReaderPool,
    request,
    options
  ) {
    const result = await point.call(this, request, options)
    const { kind } = request.operation
    if (!inside && (kind === 'history-items' || kind === 'saved-item-ids')) {
      requests.push(request.operation)
      inside = true
      try {
        await after(kind, ++pages[kind])
      } finally {
        inside = false
      }
    }
    return result
  })
  return { requests, pages }
}

const text = (body: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  state: 'completed',
  blocks: [{ type: 'text', text: body }]
})

function catchUp(
  sink: StructuredAgentSessionEventSink,
  prepare: (
    context: HistoryCatchUpContext<HistoryCatchUpJournalView>
  ) => Promise<HistoryCatchUpPlan | readonly HistoryCatchUpPlan[] | null>,
  logger?: StructuredAgentSessionLogger
) {
  return runHistoryCatchUp({
    ...(logger ? { logger } : {}),
    agentName: 'Test',
    scope: 'paged-catch-up',
    sessionId: SESSION,
    sink,
    timeoutMs: 120_000,
    readView: async (history: StructuredAgentSessionHistoryJournal) => ({
      physicalCursor: await history.reads.physicalCursor()
    }),
    prepare
  })
}

type Row = readonly [AgentJournalItemIdentity, AgentJournalItemBody]

async function seed(sink: StructuredAgentSessionEventSink, rows: readonly Row[]) {
  if (rows.length === 0) {
    return
  }
  const outcome = await catchUp(sink, async () => {
    const batches = createHistoryCatchUpBatches(() => {})
    for (const [identity, body] of rows) {
      batches.push(
        journalLifecycleItemMutation({ turnScope: AGENT_JOURNAL_THREAD_SCOPE }, identity, body)
      )
      await batches.pause()
    }
    return await batches.finish('seed', [rows.length])
  })
  expect(outcome).toBe('committed')
}

function piEntries(count: number): PiSessionEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `e${index}`,
    parentId: index === 0 ? null : `e${index - 1}`,
    type: 'message',
    timestamp: '2026-12-01T00:00:00.000Z',
    message: {
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `entry ${index}` }]
    }
  }))
}

const PI_FILE = '/sessions/pi.jsonl'
const CODEX_THREAD = 'thread-1'
const codexMessage = (ordinal: number): AgentJournalItemIdentity => ({
  provider: 'codex',
  threadId: CODEX_THREAD,
  turnId: 'turn-1',
  ordinal
})

type Prepare = (
  context: HistoryCatchUpContext<HistoryCatchUpJournalView>
) => Promise<HistoryCatchUpPlan | readonly HistoryCatchUpPlan[] | null>

const CLAUDE_PROVIDER = 'claude-session'
const claudeRow = (uuid: string, parentUuid: string, rest: Record<string, unknown>) => ({
  uuid,
  parentUuid,
  sessionId: CLAUDE_PROVIDER,
  isSidechain: false,
  timestamp: '2026-12-01T00:00:00.000Z',
  ...rest
})
const claudeReply = (uuid: string, parentUuid: string, body: string) =>
  claudeRow(uuid, parentUuid, {
    type: 'assistant',
    message: {
      id: `msg-${uuid}`,
      role: 'assistant',
      content: [{ type: 'text', text: body }],
      stop_reason: 'end_turn'
    }
  })
/** After the saved leaf `l0`: two replies the chat already holds, then a turn made outside it. */
const CLAUDE_TRANSCRIPT = [
  claudeRow('l0', 'none', { type: 'user', message: { role: 'user', content: 'leaf' } }),
  claudeReply('r0', 'l0', 'x'.repeat(1.5 * 2 ** 20)),
  claudeReply('r1', 'r0', 'y'.repeat(1.5 * 2 ** 20)),
  claudeRow('p2', 'r1', { type: 'user', message: { role: 'user', content: 'outside' } }),
  claudeReply('r3', 'p2', 'imported')
]
/** How the live run saved reply `r<index>`. */
const claudeSaved = (index: number): AgentJournalItemIdentity => ({
  provider: 'claude',
  sessionId: CLAUDE_PROVIDER,
  uuid: `r${index}`
})

/** The real Claude transcript catch-up, from a transcript file through its commit. */
async function catchUpClaude(
  sink: StructuredAgentSessionEventSink,
  logger?: StructuredAgentSessionLogger
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-paged-claude-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'projects'), { recursive: true })
  const transcriptPath = join(root, 'projects', `${CLAUDE_PROVIDER}.jsonl`)
  await writeFile(
    transcriptPath,
    `${CLAUDE_TRANSCRIPT.map((row) => JSON.stringify(row)).join('\n')}\n`
  )
  return await catchUpClaudeTranscript({
    sessionId: SESSION,
    providerSessionId: CLAUDE_PROVIDER,
    leafUuid: 'l0',
    claudeConfigDir: root,
    transcriptPath,
    sink,
    timeoutMs: 120_000,
    ...(logger ? { logger } : {})
  })
}

/**
 * Each agent's own catch-up, which reads its view before history. `read` is a seeded row the
 * catch-up reads on its first page: two 1.5 MiB rows (Claude, Codex) or 1,024 keys (Pi) per page.
 */
type Agent = 'claude' | 'codex' | 'pi'
const AGENTS: readonly Agent[] = ['claude', 'codex', 'pi']
const agents: Record<
  Agent,
  {
    seeded: () => readonly Row[]
    read: () => AgentJournalItemIdentity
    run: (
      sink: StructuredAgentSessionEventSink,
      logger?: StructuredAgentSessionLogger
    ) => Promise<boolean>
  }
> = {
  claude: {
    seeded: () => [
      [claudeSaved(0), text('x'.repeat(1.5 * 2 ** 20))],
      [claudeSaved(1), text('y'.repeat(1.5 * 2 ** 20))]
    ],
    read: () => claudeSaved(0),
    run: catchUpClaude
  },
  codex: {
    seeded: () => [
      [codexMessage(0), text('x'.repeat(1.5 * 2 ** 20))],
      [codexMessage(1), text('y'.repeat(1.5 * 2 ** 20))]
    ],
    read: () => codexMessage(0),
    run: async (sink, logger) => {
      const plan: Prepare = async ({ view, history, check }) => {
        await view()
        const staging = createCodexHistoryImportPlan({
          sessionId: SESSION,
          threadId: CODEX_THREAD,
          epoch: history.cursor().epoch,
          reads: history.reads,
          nativePromptKeys: new Set(),
          check
        })
        await staging.restore({
          id: 'turn-1',
          status: 'completed',
          items: [
            { type: 'agentMessage', id: 'm0', text: 'first' },
            { type: 'agentMessage', id: 'm1', text: 'second' }
          ]
        })
        return staging.finish()
      }
      return (await catchUp(sink, plan, logger)) === 'committed'
    }
  },
  pi: {
    seeded: () =>
      piEntries(1_000).map((entry) => [piHistoryEntryIdentity(PI_FILE, entry.id), text(entry.id)]),
    read: () => piHistoryEntryIdentity(PI_FILE, 'e0'),
    run: async (sink, logger) => {
      const plan: Prepare = async ({ view, history, check, yieldTurn }) => {
        await view()
        return createPiHistoryImportPlan({
          sessionFile: PI_FILE,
          epoch: history.cursor().epoch,
          reads: history.reads,
          path: piEntries(1_100),
          rewound: false,
          divider: false,
          check,
          yieldTurn
        })
      }
      return (await catchUp(sink, plan, logger)) === 'committed'
    }
  }
}

const REVISED = text('revised by another writer')
const ELSEWHERE = {
  provider: 'legacy',
  agent: 'claude',
  sessionId: SESSION,
  recordId: 'elsewhere'
} satisfies AgentJournalItemIdentity

/** Another writer's change between pages, each through a real journal write path. */
const MOVES = {
  /** A row the catch-up never reads, committed as any outside import is. */
  insert: (sink: StructuredAgentSessionEventSink) => seed(sink, [[ELSEWHERE, text('elsewhere')]]),
  /** The provider's live write of a row the catch-up already read. */
  revise: (sink: StructuredAgentSessionEventSink, read: AgentJournalItemIdentity) =>
    writeLive(sink, () =>
      sink.appendItem(read, REVISED, { turnScope: AGENT_JOURNAL_THREAD_SCOPE })
    ),
  /** The provider's live removal of a row the catch-up already read. */
  remove: (sink: StructuredAgentSessionEventSink, read: AgentJournalItemIdentity) =>
    writeLive(sink, () => sink.appendTombstone(read))
}
type Move = keyof typeof MOVES

const namedKeys = (operation: JournalSqlPointRead['operation']): readonly string[] =>
  operation.kind === 'history-items'
    ? operation.keys
    : operation.kind === 'saved-item-ids'
      ? operation.itemIds
      : []

async function writeLive(sink: StructuredAgentSessionEventSink, write: () => void) {
  write()
  expect(await sink.written?.()).toEqual({ ok: true })
}

describe('catch-up over paged reads', () => {
  it('keeps importing after a context reset and a read-only batch', async () => {
    const { journal, sink } = await openJournal()
    await seed(sink, [[codexMessage(0), text('discarded')]])
    await journal.write({ kind: 'epoch-replace', reason: 'legacy_import', fence: 1, items: [] })

    await catchUp(sink, async () => {
      const part = (ordinal: number, value: string) => {
        const batch = createHistoryCatchUpBatch()
        batch.push(
          journalLifecycleItemMutation(
            { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
            codexMessage(ordinal),
            text(value)
          )
        )
        return batch.finish('import', [ordinal])
      }
      const key = agentJournalItemKey(codexMessage(1))
      const check = createHistoryCatchUpBatch()
      check.expectItem(key, { canonicalItemId: key, revision: 1 })
      return [
        part(1, 'first'),
        { ...check.finish('anchor', []), followPreviousCommit: true },
        { ...part(2, 'second'), followPreviousCommit: true }
      ]
    })

    expect((await readTestJournalItems(journal)).map((item) => item.body)).toEqual([
      text('first'),
      text('second')
    ])
  })

  it.each(AGENTS)('commits a %s import read over two pages', async (agent) => {
    const { seeded, run } = agents[agent]
    const { journal, sink } = await openJournal()
    await seed(sink, seeded())
    const before = await readTestJournalItems(journal)
    const { pages } = observePages(async () => {})

    expect(await run(sink)).toBe(true)

    expect(Math.max(...Object.values(pages))).toBeGreaterThanOrEqual(2)
    expect((await readTestJournalItems(journal)).length).toBeGreaterThan(before.length)
  })

  it.each(
    AGENTS.flatMap((agent) =>
      (['insert', 'revise', 'remove'] satisfies Move[]).map((move): [Agent, Move] => [agent, move])
    )
  )('drops a %s import when another writer commits a %s between its pages', async (agent, move) => {
    const { seeded, read, run } = agents[agent]
    const readKey = agentJournalItemKey(read())
    const { journal, sink } = await openJournal()
    await seed(sink, seeded())
    const before = await readTestJournalItems(journal)
    expect(before.map(({ itemId }) => itemId)).toContain(readKey)
    const { requests } = observePages(async (_kind, page) => {
      if (page === 1) {
        await MOVES[move](sink, read())
      }
    })
    const log = recordingStructuredAgentSessionLogger()

    expect(await run(sink, log.logger)).toBe(false)

    expect(log.entries.map(({ fields }) => fields.reason)).toEqual(['stale-history'])
    expect(requests.length).toBeGreaterThanOrEqual(2)
    expect(namedKeys(requests[0]!)).toContain(readKey)
    const after = await readTestJournalItems(journal)
    const ids = before.map(({ itemId }) => itemId)
    if (move === 'insert') {
      expect(after.map(({ itemId }) => itemId)).toEqual([...ids, agentJournalItemKey(ELSEWHERE)])
    } else if (move === 'revise') {
      expect(after.map(({ itemId }) => itemId)).toEqual(ids)
      expect(after.find(({ itemId }) => itemId === readKey)?.body).toEqual(REVISED)
    } else {
      expect(after.map(({ itemId }) => itemId)).toEqual(ids.filter((id) => id !== readKey))
    }
  })

  it('converges subagent rows when another writer revises a saved one between pages', async () => {
    const { journal } = await openJournal()
    const children = Array.from({ length: 1_100 }, (_, index) => subagent(`child-${index}`))
    const rowsFor = (shown: AgentChildWorkRowView[]) =>
      new StructuredAgentSessionSubagentRows({
        journal: () => journal,
        fence: () => 1,
        currentWork: async () => ({ turnScope: () => AGENT_JOURNAL_THREAD_SCOPE }),
        readChildWork: () => shown,
        onWriteFailed: (_sessionId, error) => {
          throw error
        }
      })
    const seeded = rowsFor([children[0]!])
    seeded.changed(SESSION)
    await seeded.drain(SESSION)
    expect(await subagentState(journal, 'child-0')).toBe('working')
    const { pages } = observePages(async (_kind, page) => {
      if (page === 1) {
        const other = rowsFor([
          { ...children[0]!, state: 'done', membership: 'settled', outcome: 'succeeded' }
        ])
        other.changed(SESSION)
        await other.drain(SESSION)
      }
    })
    const rows = rowsFor(children)

    rows.changed(SESSION)
    await rows.drain(SESSION)
    expect(pages['history-items']).toBe(2)
    vi.restoreAllMocks()
    // This pass read child 0 before the revision, so the other writer's row stands until the next.
    const first = await subagentRows(journal)
    expect(first).toHaveLength(children.length)
    expect(new Set(first).size).toBe(children.length)
    expect(await subagentState(journal, 'child-0')).toBe('completed')

    rows.changed(SESSION)
    await rows.drain(SESSION)
    const converged = await subagentRows(journal)
    expect(converged).toEqual(first)
    expect(await subagentState(journal, 'child-0')).toBe('working')
    const cursor = await journal.reads.cursor()
    rows.changed(SESSION)
    await rows.drain(SESSION)
    expect(await subagentRows(journal)).toEqual(first)
    expect(await journal.reads.cursor()).toEqual(cursor)
  })
})

function subagent(providerId: string): AgentChildWorkRowView {
  return {
    id: `work-${providerId}`,
    providerId,
    kind: 'agent',
    state: 'working',
    membership: 'live',
    firstObservedAt: 1,
    observedAt: 1,
    stoppable: false,
    invocation: { invocationId: `run-${providerId}`, generation: 1 },
    residency: 'background'
  }
}

async function subagentState(journal: AgentSessionJournal, id: string) {
  const bodies = new Map(
    (await readTestJournalItems(journal)).map((item) => [item.itemId, item.body])
  )
  return journaledSubagent({ itemBody: (key) => bodies.get(key) ?? null }, id)?.state
}

async function subagentRows(journal: AgentSessionJournal): Promise<string[]> {
  const prefix = agentJournalItemKey(subagentJournalItemIdentity(''))
  return (await readTestJournalItems(journal))
    .map((item) => item.itemId)
    .filter((itemId) => itemId.startsWith(prefix))
}

describe('Pi import presence', () => {
  it(
    'finds 5,000 imported entries in bounded batches and plans nothing',
    async () => {
      const { journal, sink } = await openJournal()
      const path = piEntries(5_000)
      await seed(
        sink,
        path.map((entry) => [piHistoryEntryIdentity(PI_FILE, entry.id), text(entry.id)])
      )
      const { requests } = observePages(async () => {})

      const plan = await createPiHistoryImportPlan({
        sessionFile: PI_FILE,
        epoch: 'unused',
        reads: journal.reads,
        path,
        rewound: false,
        divider: true,
        check: () => {},
        yieldTurn: async () => {}
      })

      expect(plan).toBeNull()
      const sizes = requests.map((operation) =>
        operation.kind === 'saved-item-ids' ? operation.itemIds.length : -1
      )
      expect(sizes).toEqual([1_024, 1_024, 1_024, 1_024, 904])
      for (const operation of requests) {
        if (operation.kind === 'saved-item-ids') {
          const bytes = operation.itemIds.reduce((sum, key) => sum + Buffer.byteLength(key), 0)
          expect(bytes).toBeLessThanOrEqual(2 ** 20)
        }
      }
    },
    /* 5k real SQLite row writes through reader workers can pass the default timeout on a slow CI runner. */ 60_000
  )

  it('imports rows whose keys are their own canonical ids', async () => {
    const { journal, sink } = await openJournal()
    const path = piEntries(4)

    expect(
      await catchUp(sink, ({ history, check, yieldTurn }) =>
        createPiHistoryImportPlan({
          sessionFile: PI_FILE,
          epoch: history.cursor().epoch,
          reads: history.reads,
          path,
          rewound: false,
          divider: false,
          check,
          yieldTurn
        })
      )
    ).toBe('committed')

    const keys = path.map((entry) => agentJournalItemKey(piHistoryEntryIdentity(PI_FILE, entry.id)))
    expect(await journal.reads.savedItemIds(keys)).toEqual(keys)
    expect(await journal.reads.canonicalItemIds(keys)).toEqual(
      keys.map((itemId) => ({ itemId, canonicalItemId: itemId }))
    )
  })
})

describe('history catch-up publication', () => {
  it('publishes imported messages without their text, which the journal keeps whole', async () => {
    const { journal, sink } = await openJournal()
    const published: unknown[] = []
    journal.observeCommits((commit) => published.push(...(commit.publication?.items ?? [])))
    const identity = piHistoryEntryIdentity(PI_FILE, 'e0')

    await seed(sink, [[identity, text('imported reply')]])

    expect(published).toEqual([
      expect.objectContaining({
        itemId: agentJournalItemKey(identity),
        body: { kind: 'message', role: 'assistant', blocks: [], state: 'completed' },
        shortened: true
      })
    ])
    expect((await readTestJournalItems(journal)).map((item) => item.body)).toEqual([
      text('imported reply')
    ])
  })
})
