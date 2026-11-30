import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as sessionFileResolver from '../../native-chat/session-file-resolver'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { openTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { openStructuredAgentSessionConversationJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { claudeRecord } from '../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { crashCutResumeMarker } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-crash-cut-marker'
import { catchUpClaudeGoneRun } from './claude-gone-run-catch-up'
import * as claudeTranscriptRecovery from './claude-transcript-recovery'
import { CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES } from './claude-transcript-tail'
import type { StructuredAgentRegistration } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'

// A Claude run kept by the terminal host while Orca was closed, then ended before Orca came back.
// Its transcript decides the turn: finished there, it is not cut, offered or resumed.

const PROVIDER = '7c0d3c55-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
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
  options: { leafUuid?: string | null; savePartialReply?: boolean; padToBytes?: number } = {}
) {
  const { leafUuid = 'a0', savePartialReply = true, padToBytes } = options
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-gone-run-'))
  roots.push(root)
  const configDir = join(root, 'claude')
  await mkdir(join(configDir, 'projects', '-workspace'), { recursive: true })
  const transcriptPath = join(configDir, 'projects', '-workspace', `${PROVIDER}.jsonl`)
  await writeFile(
    transcriptPath,
    `${transcript.map((entry) => JSON.stringify(entry)).join('\n')}\n`
  )
  if (padToBytes !== undefined) {
    await truncate(transcriptPath, padToBytes)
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
    { provider: 'claude', sessionId: PROVIDER, uuid: 'u1' },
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
  if (savePartialReply) {
    await live.appendItem(
      { provider: 'claude', sessionId: PROVIDER, uuid: 'a1' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: numbers(1, 120) }] },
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
    savePartialReply: false
  })
  expect(relaunched.warnings).toEqual([])

  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.stopRows.length).toBeGreaterThan(0)
  expect(relaunched.offer?.activity?.state).toBe('working')
})

it('a first turn with no saved reply lands its reply inside that original turn', async () => {
  const firstPrompt = prompt('u1', null, 3, 'Count to 600')
  const firstReply = reply('a-first', 'u1', 5, numbers(1, 600), 'end_turn')
  const relaunched = await relaunchAfter([firstPrompt, firstReply], {
    leafUuid: null,
    savePartialReply: false
  })
  expect(relaunched.warnings).toEqual([])

  expect(relaunched.turns).toHaveLength(1)
  expect(relaunched.turns[0]?.itemId).toBe(relaunched.turnItemId)
  expect(relaunched.state).toBe('completed')
  expect(relaunched.assistantItems).toHaveLength(1)
  expect(relaunched.assistantItems[0]?.turnScope).toEqual({
    kind: 'turn',
    turnItemId: relaunched.turnItemId
  })
  expect(relaunched.stopRows).toEqual([])
  expect(relaunched.offer).toBeNull()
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

it('an oversized first-turn transcript is skipped before spawning the recovery scan', async () => {
  const recoverSpy = vi.spyOn(claudeTranscriptRecovery, 'recoverClaudeTranscript')
  const firstPrompt = prompt('u1', null, 3, 'Count to 600')
  const firstReply = reply('a-first', 'u1', 5, numbers(1, 600), 'end_turn')
  const relaunched = await relaunchAfter([firstPrompt, firstReply], {
    leafUuid: null,
    savePartialReply: false,
    padToBytes: CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES + 1
  })

  expect(recoverSpy).not.toHaveBeenCalled()
  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.offer?.activity?.state).toBe('working')
  expect(
    relaunched.warnings.some((warning) => warning.includes('exceeds the full-scan read budget'))
  ).toBe(true)
})
