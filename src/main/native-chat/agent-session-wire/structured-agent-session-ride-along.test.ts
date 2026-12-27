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

it('names the workflow a usage limit cut short when the chat continues, until a later turn succeeds', async () => {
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
      vi.setSystemTime(Date.now() + 5_000)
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
    const task = { type: 'system', task_id: 'w1', tool_use_id: 'toolu_1' }
    const CONTINUE =
      'Continue where you left off. Retry with the same models you were using, including for subagents.'
    const continued = async () => {
      await writes
      const body = words(CONTINUE)
      const ride = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        submission('user'),
        body
      )
      await ride.claim(1, AGENT_JOURNAL_THREAD_SCOPE)
      return text(ride.outgoing(body).blocks)
    }

    // What Claude Code 2.1.358 sends a chat when the limit stops a workflow's agents.
    ask('audit the routes')
    says({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'Workflow', input: { script: '…' } }]
      }
    })
    says({
      ...task,
      subtype: 'task_started',
      task_type: 'local_workflow',
      workflow_name: 'audit',
      description: 'Audit the routes'
    })
    says({
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_1',
            content:
              'Workflow launched in background. Task ID: w1\nRun ID: wf_1\nTo resume after editing the script, with the same args if this run had any: Workflow({scriptPath: "/w/audit-wf_1.js", resumeFromRunId: "wf_1"}) — agent() calls return cached results.'
          }
        ]
      }
    })
    says({ type: 'result', subtype: 'success', is_error: false, result: 'started' })
    says({
      ...task,
      subtype: 'task_progress',
      workflow_progress: [
        { type: 'workflow_agent', index: 1, label: 'api', state: 'done' },
        { type: 'workflow_agent', index: 2, label: 'web', state: 'error', error: LIMIT },
        { type: 'workflow_agent', index: 3, label: 'cli', state: 'error', error: 'It crashed' }
      ]
    })
    says({ ...task, subtype: 'task_updated', patch: { status: 'completed' } })
    says({ ...task, subtype: 'task_notification', status: 'completed', summary: 'Completed' })
    says({ type: 'result', subtype: 'success', is_error: true, result: LIMIT })

    expect(await continued()).toBe(
      `[Orca: the usage limit also stopped 1 agent of the workflow "Audit the routes", even if its notice says it completed. If its work is still needed, resume that run instead of starting it over, so the agents that finished do not run again: Workflow({scriptPath: "/w/audit-wf_1.js", resumeFromRunId: "wf_1"}), with the same args if it had any.]\n\n${CONTINUE}`
    )

    ask('leave the audit')
    says({ type: 'result', subtype: 'success', is_error: false, result: 'fine' })
    expect(await continued()).toBe(CONTINUE)
  } finally {
    await journal.close()
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
