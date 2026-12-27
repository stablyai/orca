import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { botContextNoteOf } from '../../../shared/bots/turns/bot-context-note'
import { createBotTurnContext } from '../../bots/turns/bot-turn-context'
import { HELD_BOT_RULES } from '../../bots/turns/bot-turn-rules.test-fixture'
import { createClaudeJournalTranslator } from '../../claude/structured/journal/claude-structured-journal-translation'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import type { AgentSessionHandoverContext } from './host/structured-agent-session-host-types'
import { structuredAgentSessionRideAlong } from './structured-agent-session-ride-along'

const FOLDER = '/home/me/.orca/bots/scout'
const MEMORY = join(FOLDER, 'MEMORY.md')
const OLD = '- 2026-11-01 ships on Fridays\n'
const ADDED = '- 2026-11-09 deploys freeze on Fridays'

const words = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})
const MAIL: AgentJournalMessageItem = {
  ...words('Worker report: the build is green.'),
  from: { kind: 'agent', senders: [], orchestration: null }
}

let sends = 0
const submission = (source: string): AgentJournalSubmission => {
  sends += 1
  return {
    clientMessageId: `m${sends}`,
    fence: 1,
    payloadFingerprint: `fp-${sends}`,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    source: { kind: source },
    submittedAt: sends,
    resolvedAt: null
  }
}

/** A running bot chat; each send goes through the ride-along as the handover runs it. */
function chat() {
  const files = new Map([
    [join(FOLDER, 'SOUL.md'), 'Be brief.'],
    [MEMORY, OLD]
  ])
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    replaceText: async () => false,
    writeText: async () => false
  }
  const turnContext = createBotTurnContext(fs)
  turnContext.launched(
    's1',
    'bot-1',
    FOLDER,
    { soul: 'Be brief.', memory: OLD },
    true,
    HELD_BOT_RULES,
    false
  )
  const rows: { clientMessageId: string; body: AgentJournalItemBody }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ride-along reads only these two members.
  const journal = {
    appendItem: async (identity: { clientMessageId: string }, body: AgentJournalItemBody) => {
      rows.push({ clientMessageId: identity.clientMessageId, body })
    },
    reads: { automationResultNotes: async () => ({ items: [], submissions: [] }) }
  } as unknown as AgentSessionHandoverContext['journal']
  return {
    rows,
    edit: () => files.set(MEMORY, `${OLD}${ADDED}\n`),
    /** What the agent is sent; `taken: false`, the send was refused before the agent took it. */
    send: async (
      body: AgentJournalMessageItem,
      source = 'user',
      {
        taken = true,
        scope = AGENT_JOURNAL_THREAD_SCOPE
      }: { taken?: boolean; scope?: AgentJournalTurnScope } = {}
    ) => {
      const sent = submission(source)
      const ride = structuredAgentSessionRideAlong(
        { sessionId: 's1', journal, turnContext },
        sent,
        body
      )
      await ride.claim(1, scope)
      const outgoing = ride.outgoing(body)
      if (taken) {
        await ride.taken(1)
      }
      return { blocks: outgoing.blocks, id: sent.clientMessageId }
    }
  }
}

const text = (blocks: AgentJournalMessageItem['blocks']): string =>
  blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

it("a taken send writes the change's row, and the next send carries nothing", async () => {
  const bot = chat()
  bot.edit()
  const { id } = await bot.send(MAIL, 'agent')

  expect(bot.rows.map((row) => row.clientMessageId)).toEqual([`turn-context:${id}`])
  const row = bot.rows[0]?.body
  expect(row?.kind === 'status' && botContextNoteOf(row)?.changed).toEqual(['memory'])
  expect((await bot.send(MAIL, 'agent')).blocks).toEqual(MAIL.blocks)
})

it('a refused send leaves the change for the next send', async () => {
  const bot = chat()
  bot.edit()
  await bot.send(MAIL, 'agent', { taken: false })

  expect(bot.rows).toEqual([])
  expect(text((await bot.send(MAIL, 'agent')).blocks)).toContain(ADDED)
})

afterEach(() => vi.useRealTimers())

it('keeps quota-stopped workflows distinct until each is resumed or the chat succeeds', async () => {
  const LIMIT = "You've hit your session limit · resets 6:13pm (Asia/Singapore)"
  vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
  const directory = await mkdtemp(join(tmpdir(), 'orca-limited-workflow-'))
  const database = await openTestAgentSessionDatabase(directory)
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'limited' }))
  record.provider = 'claude'
  const { sessionId } = record
  const journal = await AgentSessionJournal.open({
    database,
    identity: {
      sessionId,
      workspaceId: record.location.workspaceId,
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    }
  })
  try {
    let writes: Promise<unknown> = Promise.resolve()
    const claude = createClaudeJournalTranslator({
      sink: {
        appendItem: (identity, body, options) => {
          writes = writes.then(() => journal.appendItem(identity, body, { ...options, fence: 1 }))
        },
        appendTombstone: () => {},
        publish: () => {}
      }
    })
    let uuid = 0
    const says = (message: Record<string, unknown>, startsTurn = false) => {
      claude.handle({
        type: 'message',
        sessionId,
        observedAt: Date.now(),
        message: {
          session_id: 'claude-session',
          parent_tool_use_id: null,
          uuid: `frame-${++uuid}`,
          ...message
        },
        ...(startsTurn ? { startsTurn } : {})
      })
    }
    const ask = (text: string) =>
      says({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }, true)
    const launch = (id: string, resumeFromRunId?: string) => {
      const tool = `toolu_${id}`
      const task = { type: 'system', task_id: id, tool_use_id: tool }
      says({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: tool,
              name: 'Workflow',
              input: { scriptPath: `/w/${id}.js`, resumeFromRunId }
            }
          ]
        }
      })
      says({
        ...task,
        subtype: 'task_started',
        task_type: 'local_workflow',
        description: resumeFromRunId ? 'Retry' : 'Audit the routes'
      })
      says({
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: tool,
              content: `Workflow launched in background. Task ID: ${id}\nRun ID: wf_${id}\nTo resume after editing the script, with the same args if this run had any: Workflow({scriptPath: "/w/${id}.js", resumeFromRunId: "wf_${id}"}) — agent() calls return cached results.`
            }
          ]
        }
      })
      return task
    }
    const limited = (task: ReturnType<typeof launch>, error: string) => {
      says({
        ...task,
        subtype: 'task_progress',
        workflow_progress: [
          { type: 'workflow_agent', index: 1, label: 'api', state: 'done' },
          { type: 'workflow_agent', index: 2, label: 'web', state: 'error', error },
          { type: 'workflow_agent', index: 3, label: 'cli', state: 'error', error: 'It crashed' }
        ]
      })
      says({ ...task, subtype: 'task_updated', patch: { status: 'completed' } })
      says({ ...task, subtype: 'task_notification', status: 'completed', summary: 'Completed' })
      says({ type: 'result', subtype: 'success', is_error: true, result: error })
    }
    const continuedRuns = async () => {
      await writes
      const body = words(
        'Continue where you left off. Retry with the same models you were using, including for subagents.'
      )
      const ride = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        submission('user'),
        body
      )
      await ride.claim(1, AGENT_JOURNAL_THREAD_SCOPE)
      return [...text(ride.outgoing(body).blocks).matchAll(/resumeFromRunId: "([^"]+)"/g)].map(
        (match) => match[1]
      )
    }

    // All frames share a clock tick. Only the launch succeeded, not the reply to the notice.
    ask('audit the routes')
    const first = launch('one')
    says({ type: 'result', subtype: 'success', is_error: false, result: 'started' })
    limited(first, LIMIT)
    expect(await continuedRuns()).toEqual(['wf_one'])

    ask('audit the other project')
    limited(
      launch('two'),
      'API Error: Request rejected (429) · All available accounts have exhausted a shared session or weekly usage limit.'
    )
    expect(await continuedRuns()).toEqual(['wf_one', 'wf_two'])

    ask('resume the first audit')
    limited(launch('three', 'wf_one'), LIMIT)
    expect(await continuedRuns()).toEqual(['wf_two', 'wf_three'])

    ask('leave the audits')
    says({ type: 'result', subtype: 'success', is_error: false, result: 'fine' })
    expect(await continuedRuns()).toEqual([])
  } finally {
    await journal.close()
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
