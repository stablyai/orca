import { expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { StructuredAgentSessionTurnContextPlan } from '../../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { structuredAgentSessionRideAlong } from '../../../native-chat/agent-session-wire/structured-agent-session-ride-along'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { codexTurnParams } from './codex-structured-message-options'
import { settleCodexSendsInEndedTurn } from './codex-structured-turn-end-settlement'
import type { CodexTurnHost } from './codex-structured-turn-contract'

const FENCE = '─'.repeat(4)

function mail(
  id: string,
  details: string,
  ownerSourced?: true,
  type = 'worker_done'
): AgentJournalMessageItem {
  const head = `${FENCE} From: worker (${type}) ${FENCE}\nSubject: `
  const subject: [number, number] = [head.length, head.length + 'Parser fixed'.length]
  const text = `${head}Parser fixed\n${details}`
  const party = { address: 'worker', terminalHandle: 'worker', orcaSessionId: null, paneKey: null }
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    from: {
      kind: 'agent',
      senders: [{ party, name: 'worker', relation: 'worker' }],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:r1',
        dispatchId: null,
        messages: [
          {
            messageId: id,
            runId: 'r1',
            from: 'worker',
            content: { subject, body: [subject[1] + 1, text.length] },
            ...(ownerSourced ? { ownerSourced } : {})
          }
        ]
      }
    }
  }
}

const PLAN = {
  text: 'RULES\n\nSOUL\n\nMEMORY',
  apart: { soul: 'SOUL', notes: 'MEMORY', rest: 'RULES' },
  given: () => {}
} satisfies StructuredAgentSessionTurnContextPlan

/** What Orca sends for `body`, through the ride-along and the Codex turn. */
async function sent(host: CodexTurnHost, body: AgentJournalMessageItem, provider = 'codex') {
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 's1' })),
    provider
  }
  const ride = structuredAgentSessionRideAlong(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ride-along reads only these members here.
    {
      sessionId: 's1',
      record: () => record,
      journal: { reads: { automationResultNotes: async () => ({ items: [], submissions: [] }) } },
      turnContext: { plan: async () => PLAN, launchUpdate: async () => PLAN }
    } as unknown as Parameters<typeof structuredAgentSessionRideAlong>[0],
    {
      clientMessageId: 'm1',
      fence: 1,
      payloadFingerprint: 'fp',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      source: { kind: 'agent' },
      submittedAt: 1,
      resolvedAt: null
    },
    body
  )
  await ride.claim(1, AGENT_JOURNAL_THREAD_SCOPE)
  return codexTurnParams(host, ride.outgoing(body))
}

const codex = (runningVersion: string | null): CodexTurnHost => ({
  threadId: 'thread',
  options: new Map(),
  dispatchEchoes: createCodexDispatchEchoes(),
  connection: { request: async () => ({}) },
  activeTurnIds: new Set(),
  turnOpenWaits: createCodexTurnOpenWaits(),
  launchedCli: { runningVersion }
})

const endTurn = (host: CodexTurnHost, status: 'completed' | 'failed') =>
  settleCodexSendsInEndedTurn(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a turn's end reads only what the turn host has.
    host as unknown as Parameters<typeof settleCodexSendsInEndedTurn>[0],
    {
      sessionId: 's1',
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { id: 'turn', status } }
    }
  )
const mailKeys = (params: Awaited<ReturnType<typeof sent>>) =>
  Object.keys(params.additionalContext ?? {}).filter((key) => key.startsWith('orca_mail'))
const texts = (params: Awaited<ReturnType<typeof sent>>) =>
  params.input.map((input) => ('text' in input ? input.text : ''))

it('sends an older Codex, and any other agent, the whole message as before', async () => {
  const body = mail('msg_1', 'It keeps tabs.')
  const whole = {
    input: [
      { type: 'text', text: 'RULES\n\nSOUL\n\nMEMORY' },
      {
        type: 'text',
        text: '──── From: worker (worker_done) ────\nSubject: Parser fixed\nIt keeps tabs.'
      }
    ]
  }
  expect(await sent(codex('0.174.9'), body)).toEqual(whole)
  expect(await sent(codex(null), body)).toEqual(whole)
  expect(await sent(codex('0.175.0'), body, 'claude')).toEqual(whole)
})

it("keeps the rules and the owner's words in the message, whatever goes beside it", async () => {
  const report = await sent(codex('0.175.0'), mail('msg_1', 'It keeps tabs.'))
  expect(texts(report)[0]).toBe('RULES')
  expect(texts(report)[1]).toMatch(/\nmsg_1 \(worker_done\): Parser fixed$/)
  expect(report.additionalContext?.orca_mail_msg_1_01?.value).toContain('It keeps tabs.')

  const comment = await sent(codex('0.175.0'), mail('msg_2', 'Please use the new bucket.', true))
  expect(texts(comment)[1]).toContain('Please use the new bucket.')
  expect(mailKeys(comment)).toEqual([])

  const question = await sent(
    codex('0.175.0'),
    mail('msg_3', 'Old or new bucket?', undefined, 'question')
  )
  expect(texts(question)[1]).toContain('Old or new bucket?')
  expect(mailKeys(question)).toEqual([])
})

it('sends mail along again until a turn has read it, so the next set cannot drop it', async () => {
  const host = codex('0.175.0')
  await sent(host, mail('msg_1', 'first'))
  endTurn(host, 'failed')
  expect(mailKeys(await sent(host, mail('msg_2', 'second')))).toEqual([
    'orca_mail_msg_1_01',
    'orca_mail_msg_2_01'
  ])
  endTurn(host, 'completed')
  expect(mailKeys(await sent(host, mail('msg_3', 'third')))).toEqual(['orca_mail_msg_3_01'])
})

it('splits long mail under the size Codex cuts at, losing nothing', async () => {
  const details = `${'😀'.repeat(25_000)}\nend`
  const { additionalContext = {} } = await sent(codex('0.175.0'), mail('msg_1', details))
  const parts = Object.entries(additionalContext).filter(([key]) => key.startsWith('orca_mail'))
  expect(parts.every(([, { value }]) => Buffer.byteLength(value) <= 40_000)).toBe(true)
  const joined = parts.map(([, { value }]) => value).join('')
  expect(joined.endsWith(details)).toBe(true)
})
