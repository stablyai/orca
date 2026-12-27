import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { botContextNoteOf } from '../../../shared/bots/turns/bot-context-note'
import { createBotTurnContext } from '../../bots/turns/bot-turn-context'
import { HELD_BOT_RULES } from '../../bots/turns/bot-turn-rules.test-fixture'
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
