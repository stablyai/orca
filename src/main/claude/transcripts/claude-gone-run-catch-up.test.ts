import { SqlJournalAppends } from '../../native-chat/agent-session-journal/store/journal-sql-appends'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { openStructuredAgentSessionConversationJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { claudeRecord } from '../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { crashCutResumeMarker } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-crash-cut-marker'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { catchUpClaudeGoneRun, claudeGoneRunNeverRead } from './claude-gone-run-catch-up'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { claudePromptUuidForSubmission } from '../structured/lifecycle/claude-structured-session-id'
import {
  liftStructuredQueueRestartHold,
  structuredQueuePauses
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-pause'
import type { StructuredAgentRegistration } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'

vi.mock('node:fs/promises', { spy: true })
// A Claude run kept by the terminal host while Orca was closed, then ended before Orca came back.
// Its transcript decides the turn: finished there, it is not cut, offered or resumed.

const PROVIDER = '7c0d3c55-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
const NOW = 1_800_000_000_000
const at = (second: number) => new Date(NOW + second * 1000).toISOString()
const STEER = '1800000004000-0123456789abcdef0123456789abcdef'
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
const reply = (
  uuid: string,
  parent: string,
  second: number,
  text: string,
  stop: string | null,
  id = `msg-${uuid}`
) =>
  row(uuid, parent, second, {
    type: 'assistant',
    message: {
      id,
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
  installClaudeProfileRouter(undefined)
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const close of closers.splice(0)) {
    await close()
  }
  for (const root of roots.splice(0)) {
    await closeTestAgentSessionDatabase(join(root, 'state'))
    await rm(root, { recursive: true, force: true })
  }
})

async function relaunchAfter(
  transcript: Record<string, unknown>[],
  options: {
    leafUuid?: string | null
    savePartialReply?: boolean
    transcriptHome?: string
    clientMessageId?: string
    /** A queued message was handed to the running turn. */
    steered?: true
    /** Claude died while it wrote a line. */
    tornEnd?: true
    /** Nothing proves the run ended. */
    unproven?: true
  } = {},
  background?: true | typeof catchUpClaudeGoneRun,
  newerHelper = false
) {
  const { leafUuid = 'a0', savePartialReply = true, transcriptHome } = options
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-gone-run-'))
  roots.push(root)
  const configDir = join(root, 'claude')
  const writeHome = transcriptHome ?? configDir
  await mkdir(join(writeHome, 'projects', '-workspace'), { recursive: true })
  await writeFile(
    join(writeHome, 'projects', '-workspace', `${PROVIDER}.jsonl`),
    `${transcript.map((entry) => JSON.stringify(entry)).join('\n')}\n${options.tornEnd ? '{"type":"us' : ''}`
  )
  const base = claudeRecord(leafUuid, PROVIDER)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record fixture with this test's account home and its run's death.
  const record = {
    ...base,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir },
    lease: {
      ...base.lease,
      deathEvidence: options.unproven
        ? null
        : {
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
    options.clientMessageId
      ? { provider: 'orca', clientMessageId: options.clientMessageId }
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
  if (savePartialReply) {
    await live.appendItem(
      { provider: 'claude', sessionId: PROVIDER, uuid: 'a1' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: numbers(1, 120) }] },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: turn.itemId } }
    )
  }
  if (options.steered) {
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'And by twos?' }]
    }
    await live.queuedMessages.insert({ messageId: 'card', body, deliveryMode: 'queue' })
    await live.appendSubmission(
      {
        clientMessageId: STEER,
        payloadFingerprint: agentSessionSendBodyFingerprint(record.sessionId, body),
        body,
        fence: 1,
        handoverRecorded: true
      },
      { messageId: 'card', expect: 'waiting' }
    )
    const turnScope = { kind: 'turn', turnItemId: turn.itemId } as const
    await live.resolveDispatch({ clientMessageId: STEER, state: 'pending', fence: 1, turnScope })
  }
  if (newerHelper) {
    await live.appendItem(
      { provider: 'orca', clientMessageId: 'new-helper' },
      { kind: 'turn', turnId: 'helper', state: 'running', startedAt: NOW + 4_000 },
      { ...appendOptions, agentId: 'helper' }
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
            adapter: {
              catchUpGoneRun: typeof background === 'function' ? background : catchUpClaudeGoneRun,
              goneRunNeverRead: claudeGoneRunNeverRead
            }
          } as unknown as StructuredAgentRegistration)
        : null
  }
  const journal = (
    await openStructuredAgentSessionConversationJournal(
      { journalDatabase, logger, agents, store },
      view,
      { skipStaleOnIncomplete: !!background }
    )
  ).session.journal
  closers.push(() => journal.close())
  const settled = readAgentJournalTurn((await journal.reads.item(turn.itemId))?.body)
  const frame = await journal.history({ direction: 'tail' })
  const items: readonly AgentJournalRenderItem[] = frame.result.ok ? frame.result.page.items : []
  const text = (item: AgentJournalRenderItem) =>
    item.body.kind === 'message' && item.body.role === 'assistant'
      ? item.body.blocks.map((block) => ('text' in block ? block.text : '')).join('')
      : ''
  // What continuing the cut turn does: only a restart's own pause goes.
  await liftStructuredQueueRestartHold(journal, view.currentFence)
  return {
    waiting: (await journal.queuedMessages.list()).map(({ messageId, state }) => [
      messageId,
      state
    ]),
    paused: (await structuredQueuePauses(journal)).length > 0,
    steer: (await journal.reads.submission(STEER))?.dispatchState,
    warnings: entries.map((entry) => `${entry.message} ${JSON.stringify(entry.fields)}`),
    turnItemId: turn.itemId,
    kinds: items.map((item) => item.body.kind),
    turns: items.filter((item) => item.body.kind === 'turn'),
    toolItems: items.filter((item) => item.body.kind === 'tool-call'),
    assistantItems: items.filter(
      (item) => item.body.kind === 'message' && item.body.role === 'assistant'
    ),
    state: settled?.state,
    outcome: settled?.outcome,
    cut: await journal.reads.usageLimitCut(),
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

it('keeps a finished reply on its running turn across Claude’s saved image paths', async () => {
  const relaunched = await relaunchAfter(
    [
      ...before,
      asked,
      { ...prompt('image', 'u1', 4, '[Image: source: /chart.png]'), isMeta: true },
      reply('a1', 'image', 5, 'Done', 'end_turn')
    ],
    { savePartialReply: false }
  )
  expect(relaunched.replies).toEqual(['Done'])
  expect(relaunched.state).toBe('completed')
  expect(relaunched.turns).toHaveLength(1)
  expect(relaunched.stopRows).toEqual([])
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

// Loses a message, or sends one twice, when it goes wrong.
it('returns a handed-over message as a paused card only when the whole record proves it unread', async () => {
  const uuid = claudePromptUuidForSubmission(
    claudeRecord('a0', PROVIDER).sessionId,
    agentJournalSubmissionKey(STEER)
  )
  const cut = [...before, asked, firstPart]
  const unread = await relaunchAfter(cut, { steered: true })
  expect(unread).toMatchObject({
    warnings: [],
    steer: 'rejected',
    waiting: [['card', 'waiting']],
    paused: true
  })

  const read = row('q1', 'a1', 5, {
    type: 'attachment',
    attachment: { type: 'queued_command', prompt: 'And by twos?', source_uuid: uuid }
  })
  // Claude names a message it joined to another only outside the conversation's rows.
  const joined = { type: 'system', subtype: 'absorbed', commandUuid: uuid }
  const steered = { steered: true } as const
  for (const [transcript, options] of [
    [[...cut, read], steered],
    [[...cut, joined], steered],
    [cut, { ...steered, tornEnd: true }],
    [cut, { ...steered, unproven: true }],
    [before, steered]
  ] as const) {
    expect(await relaunchAfter([...transcript], options)).toMatchObject({
      steer: 'unknown',
      waiting: []
    })
  }
})

it('admits no terminal append when retirement races the exact turn read', async () => {
  const retired = new AbortController()
  const assertCurrent = () => retired.signal.throwIfAborted()
  using append = vi.spyOn(SqlJournalAppends.prototype, 'appendLifecycleBatch')
  const transcript = [...before, asked, firstPart, lastPart, turnEnded('d1', 'a2', 7)]
  const catchUp: typeof catchUpClaudeGoneRun = async (input) => {
    const { item } = input.journal.reads
    using _read = vi.spyOn(input.journal.reads, 'item').mockImplementationOnce(async (id) => {
      const held = await item(id)
      retired.abort()
      return held
    })
    return await catchUpClaudeGoneRun({ ...input, assertCurrent })
  }
  const opened = await relaunchAfter(transcript, {}, catchUp)
  expect(retired.signal.aborted).toBe(true)
  expect(opened.state).toBe('running')
  const writes = append.mock.calls.map(([batch]) => batch.settlementId)
  expect(writes.some((id) => id.startsWith('claude-transcript-turn-end:'))).toBe(false)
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

it('a peer delivery after a partial reply gets its own turn and does not complete the interrupted user turn', async () => {
  const peerDelivery = {
    ...prompt('u2', 'a1', 5, '<cross-session-message>ping</cross-session-message>'),
    isMeta: true,
    origin: { kind: 'peer' },
    turnOrigin: 'peer'
  }
  const peerReply = reply('a2', 'u2', 6, 'Peer answer', 'end_turn')
  const relaunched = await relaunchAfter([
    ...before,
    asked,
    firstPart,
    peerDelivery,
    peerReply,
    turnEnded('d2', 'a2', 7)
  ])
  expect(relaunched.warnings).toEqual([])
  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.stopRows.length).toBeGreaterThan(0)
  expect(relaunched.turns).toHaveLength(2)
  const peerAssistant = relaunched.assistantItems.find(
    (item) =>
      item.body.kind === 'message' &&
      item.body.blocks.some((block) => block.type === 'text' && block.text === 'Peer answer')
  )
  expect(peerAssistant?.turnScope?.kind).toBe('turn')
  expect(
    peerAssistant?.turnScope?.kind === 'turn' ? peerAssistant.turnScope.turnItemId : null
  ).not.toBe(relaunched.turnItemId)
})

it('a delivery stays in the turn while a call is open, and opens its own once a final reply ended that turn', async () => {
  const call = (id: string, parent: string, second: number) =>
    row(id, parent, second, {
      type: 'assistant',
      message: {
        id: `msg-${id}`,
        role: 'assistant',
        content: [{ type: 'tool_use', id: `toolu_${id}`, name: 'Read', input: {} }],
        stop_reason: 'tool_use'
      }
    })
  const result = (id: string, parent: string, second: number) =>
    row(`${id}-result`, parent, second, {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: `toolu_${id}`, content: 'ok' }]
      }
    })
  const delivery = (parent: string, second: number) => ({
    ...prompt('hidden', parent, second, 'hidden'),
    isMeta: true,
    turnOrigin: 'system'
  })
  const scopesOf = (relaunched: Awaited<ReturnType<typeof relaunchAfter>>) =>
    [...relaunched.toolItems, ...relaunched.assistantItems].map((item) =>
      item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : null
    )

  // The second call's own message and result say nothing about the first, still open.
  const open = await relaunchAfter([
    ...before,
    asked,
    call('c1', 'u1', 4),
    call('c2', 'c1', 5),
    result('c2', 'c2', 6),
    delivery('c2-result', 7),
    result('c1', 'hidden', 8),
    reply('a2', 'c1-result', 9, 'Answer after both', 'end_turn')
  ])
  expect(open.state).toBe('completed')
  expect(open.turns).toHaveLength(1)
  expect(new Set(scopesOf(open))).toEqual(new Set([open.turnItemId]))

  // A final reply can reuse the message id of a call whose result was never saved.
  const ended = await relaunchAfter(
    [
      ...before,
      asked,
      call('c1', 'u1', 4),
      reply('a1', 'c1', 5, 'Earlier', 'end_turn', 'msg-c1'),
      delivery('a1', 6),
      reply('a2', 'hidden', 7, 'Later', 'end_turn')
    ],
    { savePartialReply: false }
  )
  expect(ended.state).toBe('completed')
  expect(ended.turns).toHaveLength(2)
  expect(scopesOf(ended).slice(0, 2)).toEqual([ended.turnItemId, ended.turnItemId])
  expect(scopesOf(ended)[2]).toBe(ended.turns[1]!.itemId)
})
