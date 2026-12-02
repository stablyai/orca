import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterEach, expect, it, vi } from 'vitest'
import * as sessionFileResolver from '../../native-chat/session-file-resolver'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { openTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { openStructuredAgentSessionConversationJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import {
  recordingStructuredAgentSessionLogger,
  testEventSinkLogging
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { claudeRecord } from '../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { crashCutResumeMarker } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-crash-cut-marker'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { catchUpClaudeGoneRun } from './claude-gone-run-catch-up'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'
import * as transcriptRecovery from './claude-transcript-recovery'
import { createClaudeTranscriptItemReader } from './claude-transcript-item-reader'
import { ReaderSlot } from '../../native-chat/agent-session-journal/journal-sql-reader-slot'
import * as readerSpawn from '../../native-chat/agent-session-journal/journal-sql-reader-spawn'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentRegistration } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import * as heavyWorker from '../../utility-worker-host/heavy-worker-spawn'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { claudePromptUuidForSubmission } from '../structured/lifecycle/claude-structured-session-id'

// A Claude run kept by the terminal host while Orca was closed, then ended before Orca came back.
// Its transcript decides the turn: finished there, it is not cut, offered or resumed.

const PROVIDER = '7c0d3c55-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
const FIRST_PROMPT_UUID = claudePromptUuidForSubmission(
  claudeRecord(null, PROVIDER).sessionId,
  agentJournalSubmissionKey('prompt-1')
)
const NOW = 1_800_000_000_000
const at = (second: number) => new Date(NOW + second * 1000).toISOString()
const numbers = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => String(from + index)).join('\n')

const row = (
  uuid: string,
  parentUuid: string | null,
  second: number,
  rest: Record<string, unknown>
) => ({
  uuid,
  parentUuid,
  sessionId: PROVIDER,
  isSidechain: false,
  timestamp: at(second),
  ...rest
})
const prompt = (uuid: string, parent: string | null, second: number, text: string) =>
  row(uuid, parent, second, { type: 'user', message: { role: 'user', content: text } })
const reply = (uuid: string, parent: string, second: number, text: string, stop: string | null) =>
  row(uuid, parent, second, {
    type: 'assistant',
    message: {
      id: `msg-${uuid}`,
      role: 'assistant',
      content: [{ type: 'text', text }],
      stop_reason: stop
    }
  })
const turnEnded = (uuid: string, parent: string, second: number) =>
  row(uuid, parent, second, { type: 'system', subtype: 'turn_duration', durationMs: 4000 })
const taskNotification = (uuid: string, parent: string, second: number, summary: string) =>
  row(uuid, parent, second, {
    type: 'user',
    origin: { kind: 'task-notification', producer: 'session-task', runId: 'bg-run-1' },
    message: {
      role: 'user',
      content: `<task-notification><status>completed</status><summary>${summary}</summary></task-notification>`
    }
  })

// The turn before ends at the saved leaf; the cut turn's prompt and first reply were saved live.
const before = [
  prompt('u0', null, 0, 'Say hi'),
  reply('a0', 'u0', 1, 'hi', 'end_turn'),
  turnEnded('d0', 'a0', 2)
]
const asked = prompt('u1', 'd0', 3, 'Count to 600')
const firstPart = reply('a1', 'u1', 4, numbers(1, 300), null)
const lastPart = reply('a2', 'a1', 6, numbers(301, 600), 'end_turn')

const roots: string[] = []
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  installClaudeProfileRouter(undefined)
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const close of closers.splice(0)) {
    await close()
  }
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function relaunchAfter(
  transcript: Record<string, unknown>[],
  options: {
    leafUuid?: string | null
    savedReply?: 'none' | 'partial' | 'final'
    transcriptHome?: string
    oversized?: boolean
    rowsBeforeTail?: number
  } = {}
) {
  const {
    leafUuid = 'a0',
    savedReply = 'partial',
    transcriptHome,
    oversized = false,
    rowsBeforeTail = 0
  } = options
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-gone-run-'))
  roots.push(root)
  const configDir = join(root, 'claude')
  const writeHome = transcriptHome ?? configDir
  await mkdir(join(writeHome, 'projects', '-workspace'), { recursive: true })
  const filePath = join(writeHome, 'projects', '-workspace', `${PROVIDER}.jsonl`)
  const lines = transcript.map((entry) => `${JSON.stringify(entry)}\n`)
  if (oversized) {
    const file = await open(filePath, 'w')
    try {
      const prefix = lines.slice(0, rowsBeforeTail).join('')
      if (prefix.length) {
        await file.write(prefix, 0)
      }
      await file.write(
        `\n${lines.slice(rowsBeforeTail).join('')}`,
        Buffer.byteLength(prefix) + 16 * 1024 * 1024
      )
    } finally {
      await file.close()
    }
  } else {
    await writeFile(filePath, lines.join(''))
  }
  const base = claudeRecord(leafUuid, PROVIDER)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record fixture with this test's account home and its run's death.
  const record = {
    ...base,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir },
    lease: {
      ...base.lease,
      deathEvidence: {
        kind: 'exit-observed',
        detail: 'SIGTERM',
        observedAt: NOW + 60_000,
        ownerFence: 1
      }
    }
  } as AgentSessionRecord
  const view = agentSessionConversationView(record)
  const journalDatabase = await openTestAgentSessionDatabase(join(root, 'state'))
  const { logger, entries } = recordingStructuredAgentSessionLogger()

  // The live run, as Orca saved it before quitting.
  const live = (
    await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
      acquisition: true
    })
  ).session.journal
  const appendOptions = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  const userItem = await live.appendItem(
    leafUuid === null
      ? { provider: 'orca', clientMessageId: 'prompt-1' }
      : { provider: 'claude', sessionId: PROVIDER, uuid: 'u1' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Count to 600' }] },
    appendOptions
  )
  const turn = await live.appendItem(
    { provider: 'orca', clientMessageId: 'turn-1' },
    {
      kind: 'turn',
      turnId: 't1',
      state: 'running',
      startedAt: NOW + 3000,
      userItemId: userItem.itemId
    },
    appendOptions
  )
  if (savedReply !== 'none') {
    const partialUuid = leafUuid === null ? 'block:msg-a1:0' : 'a1'
    const uuid = savedReply === 'final' ? 'a2' : partialUuid
    const text = savedReply === 'final' ? numbers(301, 600) : numbers(1, 120)
    await live.appendItem(
      { provider: 'claude', sessionId: PROVIDER, uuid },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: turn.itemId } }
    )
  }
  await live.close()

  const store = {
    getConversation: () => view,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined
  }
  // Relaunch: the chat opens at rest with its run gone; Claude's adapter is reached by its agent.
  const agents = {
    registration: (agent: string) =>
      agent === 'claude'
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: open reads only the adapter's gone-run catch-up.
          ({
            adapter: { catchUpGoneRun: catchUpClaudeGoneRun }
          } as unknown as StructuredAgentRegistration)
        : null
  }
  const journal = (
    await openStructuredAgentSessionConversationJournal(
      { journalDatabase, logger, agents, store },
      view
    )
  ).session.journal
  closers.push(() => journal.close())
  const frame = await journal.history({ direction: 'tail' })
  const items: readonly AgentJournalRenderItem[] = frame.result.ok ? frame.result.page.items : []
  const text = (item: AgentJournalRenderItem) =>
    item.body.kind === 'message' && item.body.role === 'assistant'
      ? item.body.blocks.map((block) => ('text' in block ? block.text : '')).join('')
      : ''
  return {
    warnings: entries.map((entry) => `${entry.message} ${JSON.stringify(entry.fields)}`),
    turnItemId: turn.itemId,
    turns: items.filter((item) => item.body.kind === 'turn'),
    assistantItems: items.filter(
      (item) => item.body.kind === 'message' && item.body.role === 'assistant'
    ),
    state: readAgentJournalTurn(items.find((item) => item.itemId === turn.itemId)?.body)?.state,
    stopRows: items.filter((item) => item.body.kind === 'status' && item.body.tone === 'error'),
    replies: items.map(text).filter(Boolean),
    // The offer a crash cut leaves: it drives both the automatic resume and the Continue button.
    offer: crashCutResumeMarker({
      sessionId: record.sessionId,
      cut: await journal.reads.restartCut(),
      record,
      crashedRuntime: 'last-run',
      settledSince: 0
    })
  }
}

it('a turn Claude finished in its transcript after Orca quit settles as finished, not cut', async () => {
  const relaunched = await relaunchAfter([
    ...before,
    asked,
    firstPart,
    lastPart,
    turnEnded('d1', 'a2', 7)
  ])
  expect(relaunched.warnings).toEqual([])

  expect(relaunched.state).toBe('completed')
  expect(relaunched.stopRows).toEqual([])
  expect(relaunched.offer).toBeNull()
  // The rest of the reply lands once, after the part saved live.
  expect(relaunched.replies.filter((text) => text.includes('600'))).toHaveLength(1)
  expect(relaunched.replies.filter((text) => text.startsWith('1\n'))).toHaveLength(1)
})

const firstPrompt = { ...asked, uuid: FIRST_PROMPT_UUID, parentUuid: null }
const finishedFirstTurn = [
  firstPrompt,
  { ...firstPart, parentUuid: FIRST_PROMPT_UUID },
  lastPart,
  turnEnded('d1', 'a2', 7)
]

async function useTranscriptRecoveryWorker() {
  // Vitest does not resolve imports inside a separate Node worker's TypeScript entry.
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-transcript-worker-'))
  roots.push(root)
  const workerPath = join(root, 'claude-conversation-fork-worker-entry.cjs')
  await build({
    entryPoints: [join(__dirname, 'claude-conversation-fork-worker-entry.ts')],
    outfile: workerPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['@anthropic-ai/claude-agent-sdk'],
    logLevel: 'silent'
  })
  vi.spyOn(heavyWorker, 'spawnHeavyWorker').mockImplementation((file, options) =>
    spawnWorkerThread(options.name === 'orca-claude-rewind-transcript' ? workerPath : file, options)
  )
}

it.each([
  { case: 'before any reply was saved', savedReply: 'none', oversized: false },
  {
    case: 'with a partial reply near the tail of a large file',
    savedReply: 'partial',
    oversized: true
  }
] as const)('completes the original first turn $case', async ({ savedReply, oversized }) => {
  if (savedReply === 'none') {
    await useTranscriptRecoveryWorker()
  }
  const relaunched = await relaunchAfter(finishedFirstTurn, {
    leafUuid: null,
    savedReply,
    oversized
  })

  expect(relaunched.warnings).toEqual([])
  expect(relaunched.turns.map((turn) => turn.itemId)).toEqual([relaunched.turnItemId])
  expect(relaunched.state).toBe('completed')
  expect(relaunched.stopRows).toEqual([])
  expect(relaunched.offer).toBeNull()
  expect(relaunched.replies).toEqual([numbers(1, 300), numbers(301, 600)])
  expect(relaunched.assistantItems.map((item) => item.turnScope)).toEqual([
    { kind: 'turn', turnItemId: relaunched.turnItemId },
    { kind: 'turn', turnItemId: relaunched.turnItemId }
  ])
})

it('skips whole-transcript recovery when the first turn has no derivable leaf and the file is oversized', async () => {
  const recover = vi.spyOn(transcriptRecovery, 'recoverClaudeTranscript')
  const relaunched = await relaunchAfter(finishedFirstTurn, {
    leafUuid: null,
    savedReply: 'none',
    oversized: true
  })

  expect(recover).not.toHaveBeenCalled()
  expect(relaunched.warnings).toEqual([expect.stringContaining('transcript-too-large')])
  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.replies).toEqual([])
})

it('leaves a saved reply outside the transcript tail budget and skips whole-file recovery', async () => {
  const recover = vi.spyOn(transcriptRecovery, 'recoverClaudeTranscript')
  const relaunched = await relaunchAfter(finishedFirstTurn, {
    leafUuid: null,
    savedReply: 'partial',
    oversized: true,
    rowsBeforeTail: 2
  })

  expect(recover).not.toHaveBeenCalled()
  expect(relaunched.warnings).toEqual([expect.stringContaining('transcript-too-large')])
  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.replies).toEqual([numbers(1, 120)])
})

it('completes the first turn when its saved final reply is the only end marker', async () => {
  const relaunched = await relaunchAfter(
    [firstPrompt, { ...lastPart, parentUuid: FIRST_PROMPT_UUID }],
    { leafUuid: null, savedReply: 'final' }
  )

  expect(relaunched.state).toBe('completed')
  expect(relaunched.offer).toBeNull()
  expect(relaunched.replies).toEqual([numbers(301, 600)])
})

it('cannot complete the first turn from a replaced transcript prompt', async () => {
  await useTranscriptRecoveryWorker()
  const relaunched = await relaunchAfter([{ ...asked, parentUuid: null }, firstPart, lastPart], {
    leafUuid: null,
    savedReply: 'none'
  })

  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.offer?.activity?.state).toBe('working')
  expect(relaunched.replies).toEqual([])
})

it('a turn Claude died in mid-reply still imports what it wrote and is cut and offered', async () => {
  const relaunched = await relaunchAfter([...before, asked, firstPart])
  expect(relaunched.warnings).toEqual([])

  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.stopRows).toHaveLength(1)
  expect(relaunched.offer?.activity?.state).toBe('working')
  expect(relaunched.replies.filter((text) => text.startsWith('1\n'))).toHaveLength(1)
  expect(relaunched.replies.some((text) => text.endsWith('300'))).toBe(true)
})

it("the turn before's end never finishes a prompt Claude never wrote down", async () => {
  const relaunched = await relaunchAfter(before)
  expect(relaunched.warnings).toEqual([])

  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.offer?.activity?.state).toBe('working')
})

it('an auth or API error reply with stop_sequence stays interrupted and continuable', async () => {
  const authError = row('a-auth-err', 'u1', 5, {
    type: 'assistant',
    error: 'authentication_failed',
    is_api_error_message: true,
    message: {
      id: 'msg-auth-err',
      role: 'assistant',
      model: '<synthetic>',
      content: [{ type: 'text', text: 'Not logged in · Please run /login' }],
      stop_reason: 'stop_sequence',
      stop_sequence: ''
    }
  })
  const relaunched = await relaunchAfter([...before, asked, authError], {
    savedReply: 'none'
  })
  expect(relaunched.warnings).toEqual([])

  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.stopRows.length).toBeGreaterThan(0)
  expect(relaunched.offer?.activity?.state).toBe('working')
})

it('a stalled transcript lookup aborts at its deadline, releases its permit, and lets open settle', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const finished = [...before, asked, firstPart, lastPart, turnEnded('d1', 'a2', 7)]
  let stalled = 0
  let releaseGate!: () => void
  const allFourStalled = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  const spy = vi.spyOn(sessionFileResolver, 'resolveSessionFilePath').mockImplementation(() => {
    stalled += 1
    if (stalled === 4) {
      releaseGate()
    }
    return new Promise<string | null>(() => {})
  })

  const opens = Array.from({ length: 4 }, () => relaunchAfter(finished))
  await allFourStalled
  await vi.advanceTimersByTimeAsync(5_000)

  const settled = await Promise.all(opens)
  for (const result of settled) {
    expect(result.state).toBe('interrupted')
    expect(result.offer?.activity?.state).toBe('working')
  }

  spy.mockRestore()
  vi.useRealTimers()

  // All 4 permits were released, so a subsequent chat recovers immediately without waiting.
  const recovered = await relaunchAfter(finished)
  expect(recovered.warnings).toEqual([])
  expect(recovered.state).toBe('completed')
  expect(recovered.offer).toBeNull()
})

it('probes known homes before enumerating profiles and discovers fallbacks asynchronously', async () => {
  const finished = [...before, asked, firstPart, lastPart, turnEnded('d1', 'a2', 7)]
  const fallbackRoot = await mkdtemp(join(tmpdir(), 'orca-claude-fallback-'))
  roots.push(fallbackRoot)
  const fallbackHome = join(fallbackRoot, 'profile-b')
  const syncHomes = vi.fn(() => [fallbackHome])
  const asyncHomes = vi.fn(async () => [fallbackHome])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: findTranscript reads only systemDefaultHome and accountHomesAsync.
  installClaudeProfileRouter({
    systemDefaultHome: () => join(fallbackRoot, 'unused-default'),
    accountHomes: syncHomes,
    accountHomesAsync: asyncHomes
  } as unknown as ClaudeProfileRouter)

  // Hit in the chat's own home: neither sync nor async profile enumeration runs.
  const hit = await relaunchAfter(finished)
  expect(hit.state).toBe('completed')
  expect(syncHomes).not.toHaveBeenCalled()
  expect(asyncHomes).not.toHaveBeenCalled()

  // Miss in known homes: falls back asynchronously without touching sync accountHomes().
  const miss = await relaunchAfter(finished, { transcriptHome: fallbackHome })
  expect(miss.warnings).toEqual([])
  expect(miss.state).toBe('completed')
  expect(syncHomes).not.toHaveBeenCalled()
  expect(asyncHomes).toHaveBeenCalledTimes(1)
})

it('a task-notification provider cycle after an interrupted user turn does not falsely complete the user turn', async () => {
  const wake = taskNotification('tn1', 'a1', 5, 'Background task finished')
  const wakeReply = reply('a2', 'tn1', 6, 'Background task summary', 'end_turn')
  const relaunched = await relaunchAfter([
    ...before,
    asked,
    firstPart,
    wake,
    wakeReply,
    turnEnded('d2', 'a2', 7)
  ])
  expect(relaunched.warnings).toEqual([])
  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.stopRows.length).toBeGreaterThan(0)
  // Both the interrupted user turn's partial reply and the internal wake reply are preserved.
  expect(relaunched.replies.some((text) => text.endsWith('300'))).toBe(true)
  expect(relaunched.replies.some((text) => text.includes('Background task summary'))).toBe(true)
  // The internal wake reply does not attach to the unfinished external user turn.
  const wakeItem = relaunched.assistantItems.find(
    (item) =>
      item.body.kind === 'message' &&
      item.body.blocks.some((b) => 'text' in b && b.text.includes('Background task summary'))
  )
  expect(wakeItem?.turnScope).not.toEqual({ kind: 'turn', turnItemId: relaunched.turnItemId })
})

it('a task-notification or external follow-up prompt after a completed user turn preserves its completion', async () => {
  const wake = taskNotification('tn1', 'd1', 8, 'Background task finished')
  const wakePartial = reply('a3', 'tn1', 9, 'Still processing wake', null)
  const withWake = await relaunchAfter([
    ...before,
    asked,
    firstPart,
    lastPart,
    turnEnded('d1', 'a2', 7),
    wake,
    wakePartial
  ])
  expect(withWake.warnings).toEqual([])
  expect(withWake.state).toBe('completed')
  expect(withWake.offer).toBeNull()

  const followUp = prompt('u2', 'a2', 8, 'Follow-up outside Orca')
  const followUpReply = reply('a3', 'u2', 9, 'Follow-up answer', null)
  const withFollowUp = await relaunchAfter([
    ...before,
    asked,
    firstPart,
    lastPart,
    followUp,
    followUpReply
  ])
  expect(withFollowUp.warnings).toEqual([])
  expect(withFollowUp.state).toBe('completed')
  expect(withFollowUp.offer).toBeNull()
})

it('an external follow-up prompt that finishes does not complete an earlier interrupted user turn', async () => {
  const followUp = prompt('u2', 'a1', 5, 'Follow-up outside Orca')
  const followUpReply = reply('a2', 'u2', 6, 'Follow-up answer', 'end_turn')
  const relaunched = await relaunchAfter([
    ...before,
    asked,
    firstPart,
    followUp,
    followUpReply,
    turnEnded('d2', 'a2', 7)
  ])
  expect(relaunched.warnings).toEqual([])
  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.stopRows.length).toBeGreaterThan(0)
})

it('keeps catch-up SQL scans O(1) across N and 10N history turns and tail rows', async () => {
  async function measure(turns: number, tailPairs: number) {
    const root = await mkdtemp(join(tmpdir(), 'orca-claude-catchup-bounds-'))
    roots.push(root)
    const configDir = join(root, 'claude')
    await mkdir(join(configDir, 'projects', '-workspace'), { recursive: true })
    const transcript: Record<string, unknown>[] = [...before]
    let parent = 'd0'
    for (let index = 0; index < tailPairs; index++) {
      const u = `tu-${index}`
      const a = `ta-${index}`
      transcript.push(prompt(u, parent, 10 + index * 2, `tail prompt ${index}`))
      transcript.push(reply(a, u, 11 + index * 2, `tail reply ${index}`, 'end_turn'))
      parent = a
    }
    const filePath = join(configDir, 'projects', '-workspace', `${PROVIDER}.jsonl`)
    await writeFile(filePath, `${transcript.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
    const base = claudeRecord('a0', PROVIDER)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture record with test home.
    const record = {
      ...base,
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir }
    } as AgentSessionRecord
    const view = agentSessionConversationView(record)
    const journalDatabase = await openTestAgentSessionDatabase(join(root, 'state'))
    const { logger } = recordingStructuredAgentSessionLogger()
    const journal = (
      await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
        acquisition: true
      })
    ).session.journal
    closers.push(() => journal.close())
    for (let index = 0; index < turns; index++) {
      const user = await journal.appendItem(
        { provider: 'orca', clientMessageId: `seed-u-${index}` },
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `seed ${index}` }] },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `seed-t-${index}` },
        {
          kind: 'turn',
          turnId: `seed-turn-${index}`,
          state: 'completed',
          outcome: 'success',
          userItemId: user.itemId
        },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    const visitSpy = vi.spyOn(journal.reads, 'visitItems')
    const promptSpy = vi.spyOn(journal.reads, 'claudeHistoryPrompts')
    const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
    deferred.bind({ journal, fence: 1, publish: () => {} })
    const caughtUp = await catchUpClaudeTranscript({
      sessionId: record.sessionId,
      providerSessionId: PROVIDER,
      leafUuid: 'a0',
      claudeConfigDir: configDir,
      transcriptPath: filePath,
      sink: deferred.sink,
      logger
    })
    deferred.close()
    expect(caughtUp).toBe(true)
    return {
      visitCalls: visitSpy.mock.calls.length,
      promptCalls: promptSpy.mock.calls.length
    }
  }

  const small = await measure(20, 10)
  const large = await measure(200, 100)
  // Saved-leaf catch-up never scans journal turns, and resolves tail prompts in one batch (not R+1).
  expect(small.visitCalls).toBe(0)
  expect(large.visitCalls).toBe(0)
  expect(small.promptCalls).toBe(1)
  expect(large.promptCalls).toBe(1)

  // Assistant-only tail (zero user/attachment rows) skips prompt scans completely.
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-catchup-assistant-only-'))
  roots.push(root)
  const configDir = join(root, 'claude')
  await mkdir(join(configDir, 'projects', '-workspace'), { recursive: true })
  const filePath = join(configDir, 'projects', '-workspace', `${PROVIDER}.jsonl`)
  await writeFile(
    filePath,
    `${[...before, reply('a-only-1', 'd0', 10, 'only assistant', 'end_turn')]
      .map((entry) => JSON.stringify(entry))
      .join('\n')}\n`
  )
  const base = claudeRecord('a0', PROVIDER)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture record with test home.
  const record = {
    ...base,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir }
  } as AgentSessionRecord
  const journalDatabase = await openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const journal = (
    await openStructuredAgentSessionConversationJournal(
      { journalDatabase, logger },
      agentSessionConversationView(record),
      { acquisition: true }
    )
  ).session.journal
  closers.push(() => journal.close())
  const promptSpy = vi.spyOn(journal.reads, 'claudeHistoryPrompts')
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
  deferred.bind({ journal, fence: 1, publish: () => {} })
  const assistantOnly = await catchUpClaudeTranscript({
    sessionId: record.sessionId,
    providerSessionId: PROVIDER,
    leafUuid: 'a0',
    claudeConfigDir: configDir,
    transcriptPath: filePath,
    sink: deferred.sink,
    logger
  })
  deferred.close()
  expect(assistantOnly).toBe(true)
  expect(promptSpy).not.toHaveBeenCalled()
})

it('cancels queued SQL reads before and during readInOrder without running further scans', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-catchup-cancel-'))
  roots.push(root)
  const configDir = join(root, 'claude')
  await mkdir(join(configDir, 'projects', '-workspace'), { recursive: true })
  const filePath = join(configDir, 'projects', '-workspace', `${PROVIDER}.jsonl`)
  await writeFile(
    filePath,
    `${[...before, asked, firstPart, lastPart].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  )
  const base = claudeRecord('a0', PROVIDER)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture record with test home.
  const record = {
    ...base,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir }
  } as AgentSessionRecord
  const view = agentSessionConversationView(record)
  const journalDatabase = await openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const journal = (
    await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
      acquisition: true
    })
  ).session.journal
  closers.push(() => journal.close())
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
  deferred.bind({ journal, fence: 1, publish: () => {} })

  // 1) Abort while queued behind an earlier readInOrder: zero SQL reads execute after release.
  const origHasItems = journal.reads.hasItems.bind(journal.reads)
  const cursorSpy = vi.spyOn(journal.reads, 'physicalCursor')
  const hasItemsSpy = vi.spyOn(journal.reads, 'hasItems')
  const promptSpy = vi.spyOn(journal.reads, 'claudeHistoryPrompts')
  let releaseGate!: () => void
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  let enteredGate!: () => void
  const gateReady = new Promise<void>((resolve) => {
    enteredGate = resolve
  })
  const readInOrderSpy = vi.spyOn(journal, 'readInOrder')
  const blocking = journal.readInOrder(async () => {
    enteredGate()
    await gate
  })
  await gateReady

  const beforeController = new AbortController()
  const queuedCatchUp = catchUpClaudeTranscript({
    sessionId: record.sessionId,
    providerSessionId: PROVIDER,
    leafUuid: 'a0',
    claudeConfigDir: configDir,
    transcriptPath: filePath,
    sink: deferred.sink,
    signal: beforeController.signal,
    logger
  })
  // Wait deterministically for catch-up to enqueue behind the blocking readInOrder.
  await vi.waitFor(() => expect(readInOrderSpy).toHaveBeenCalledTimes(2))
  beforeController.abort(new Error('cancelled-before-sql'))
  releaseGate()
  await blocking
  expect(await queuedCatchUp).toBe(false)
  expect(cursorSpy).not.toHaveBeenCalled()
  expect(hasItemsSpy).not.toHaveBeenCalled()
  expect(promptSpy).not.toHaveBeenCalled()

  // 2) Abort while a SQL read is in flight inside readInOrder: stops before subsequent SQL reads.
  const duringController = new AbortController()
  hasItemsSpy.mockImplementationOnce(async (signal) => {
    const result = await origHasItems(signal)
    duringController.abort(new Error('cancelled-after-first-sql'))
    return result
  })
  const originSpy = vi.spyOn(journal.reads, 'historyOrigin')
  const abortedMidway = await catchUpClaudeTranscript({
    sessionId: record.sessionId,
    providerSessionId: PROVIDER,
    leafUuid: 'a0',
    claudeConfigDir: configDir,
    transcriptPath: filePath,
    sink: deferred.sink,
    signal: duringController.signal,
    logger
  })
  expect(abortedMidway).toBe(false)
  expect(originSpy).not.toHaveBeenCalled()
  expect(promptSpy).not.toHaveBeenCalled()

  // Subsequent journal operations on the same chat proceed immediately.
  const afterCursor = await journal.readInOrder((reads) => reads.physicalCursor())
  expect(afterCursor.sequence).toBeGreaterThanOrEqual(0)
  deferred.close()
})

it('batches whole-transcript recovery chunks into one prompt lookup per chunk instead of per prompt', async () => {
  const promptCalls: string[][] = []
  const reader = await createClaudeTranscriptItemReader(
    {
      claudeHistoryPrompts: async (_sessionId, uuids) => {
        promptCalls.push([...uuids])
        return []
      },
      historyItems: async (itemIds) =>
        itemIds.map((key) => ({ key, canonicalItemId: key, item: null, removed: false }))
    },
    'session-recover-batch',
    [],
    []
  )
  // No initial prompt scan when starting a whole-transcript recovery with no tail batch.
  expect(promptCalls).toEqual([])
  const chunk: Record<string, unknown>[] = []
  let parent: string | null = null
  for (let index = 0; index < 100; index++) {
    const u = `rec-u-${index}`
    const a = `rec-a-${index}`
    chunk.push(prompt(u, parent, index * 2, `prompt ${index}`))
    chunk.push(reply(a, u, index * 2 + 1, `reply ${index}`, 'end_turn'))
    parent = a
  }
  await reader.loadRows(chunk, PROVIDER)
  for (const entry of chunk) {
    await reader.loadRow(entry, PROVIDER)
  }
  expect(promptCalls).toHaveLength(1)
  expect(promptCalls[0]).toHaveLength(100)
})

it('rejects a posted SQL reader request immediately when its signal aborts behind slow worker work', async () => {
  const posted: { id: number }[] = []
  const worker = Object.assign(new EventEmitter(), {
    postMessage: (message: { id: number }) => {
      posted.push(message)
    },
    ref: () => {},
    unref: () => {},
    terminate: async () => {
      worker.emit('exit', 0)
      return 0
    }
  })
  vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: controlled worker stub for ReaderSlot cancellation test.
    worker as unknown as readerSpawn.JournalSqlReaderWorker
  )
  const slot = new ReaderSlot('/tmp/test.sqlite', '/tmp/test.sqlite', '/tmp/worker.js')
  closers.push(() => slot.close())
  worker.emit('message', { type: 'ready' })

  const first = slot.request({
    kind: 'point',
    request: { sessionId: 's1', operation: { kind: 'has-items' } }
  })
  const controller = new AbortController()
  const second = slot.request(
    { kind: 'point', request: { sessionId: 's1', operation: { kind: 'has-items' } } },
    { signal: controller.signal }
  )
  // Wait deterministically for both requests to be admitted and posted to the worker.
  await vi.waitFor(() => expect(posted).toHaveLength(2))

  // Abort the second request while the first reply is still withheld: it must reject immediately,
  // while keeping slot pending accounting until the worker actually replies.
  controller.abort(new Error('posted-read-cancelled'))
  await expect(second).rejects.toThrow('posted-read-cancelled')
  expect(slot.pendingCount).toBe(2)

  // Later replies for both requests settle cleanly and release accounting.
  worker.emit('message', {
    id: posted[1]!.id,
    type: 'point',
    result: { kind: 'has-items', hasItems: true }
  })
  worker.emit('message', {
    id: posted[0]!.id,
    type: 'point',
    result: { kind: 'has-items', hasItems: true }
  })
  await expect(first).resolves.toMatchObject({ type: 'point' })
  expect(slot.pendingCount).toBe(0)
})
