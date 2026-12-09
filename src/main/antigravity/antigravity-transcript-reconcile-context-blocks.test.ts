import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { acpDispatchPrompt } from '../acp/turns/acp-prompt-content'
import { botIdleItemsNote } from '../bots/bot-active-work'
import { prependedContextOf } from '../native-chat/agent-session-wire/delivery/structured-agent-session-handover-dispatch'
import { structuredAgentSessionRideAlong } from '../native-chat/agent-session-wire/structured-agent-session-ride-along'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness,
  TEST_NOW
} from './antigravity-transcript-reconcile.test-fixture'

afterEach(cleanupAntigravityReconcileHarnesses)

type Harness = Awaited<ReturnType<typeof setupAntigravityReconcileHarness>>
type Journal = Awaited<ReturnType<Harness['openForWrite']>>

const MAIL_FROM: AgentMessageSource = { kind: 'agent', senders: [], orchestration: null }

const at = (seconds: number) => new Date(TEST_NOW + seconds * 1000).toISOString()

const userLine = (stepIndex: number, request: string) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: at(stepIndex),
    content: `<USER_REQUEST>\n${request}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: ${at(stepIndex)}.\n</ADDITIONAL_METADATA>`
  })

const replyLine = (stepIndex: number, text: string) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: at(stepIndex),
    model: 'gemini-4-neon-high',
    content: text
  })

/** The `<USER_REQUEST>` agy 1.5.25 writes for Orca's prompt: its text blocks joined with nothing
 *  between them, images and U+200B dropped (observed over `agy acp`). */
async function agyRecordedRequest(
  journal: Journal,
  sessionId: string,
  cwd: string,
  own: AgentJournalMessageItem,
  source: { kind: string } | undefined,
  context: string
): Promise<string> {
  const plan = { text: context, given: () => {} }
  const submission: AgentJournalSubmission = {
    clientMessageId: 'send',
    fence: 1,
    payloadFingerprint: 'fingerprint',
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    ...(source ? { source } : {}),
    submittedAt: 1,
    resolvedAt: null
  }
  const rideAlong = structuredAgentSessionRideAlong(
    { sessionId, journal, turnContext: { plan: async () => plan, launchUpdate: async () => plan } },
    submission,
    own
  )
  await rideAlong.claim(1, AGENT_JOURNAL_THREAD_SCOPE)
  const sent = rideAlong.outgoing(own)
  const blocks = await acpDispatchPrompt(
    sent,
    {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      connection: {
        initialize: async () => ({
          protocolVersion: 1,
          agentCapabilities: { promptCapabilities: { image: true } }
        })
      },
      cwd
    },
    prependedContextOf(own, sent)
  )
  if (!Array.isArray(blocks)) {
    throw new Error('prompt refused')
  }
  return blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('')
    .replaceAll('\u200b', '')
}

async function seedRoomTurns(harness: Harness, sessionId: string) {
  const idle = botIdleItemsNote(
    new Map(),
    sessionId,
    [{ number: 3, key: 'working', chatId: 'chat-1' }],
    () => sessionId
  )
  if (!idle) {
    throw new Error('no idle-item note')
  }
  const turns: {
    own: AgentJournalMessageItem
    source?: { kind: string }
    context: string
  }[] = [
    // Agent mail gets Orca's context as its own leading block.
    {
      own: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Message from worker w1:\nItem 3 is done.' }],
        from: MAIL_FROM
      },
      source: { kind: 'agent' },
      context: idle.text
    },
    // agy takes no TIFF inline, so the image goes as an `@path` text block after the words.
    {
      own: {
        kind: 'message',
        role: 'user',
        blocks: [
          { type: 'text', text: 'And this scan?' },
          { type: 'image-ref', path: join(harness.root, 'scan.tiff') }
        ]
      },
      source: { kind: 'user' },
      context: 'Linked skills changed: /deploy-preview is gone.'
    }
  ]
  const live = await harness.openForWrite()
  const requests: string[] = []
  for (const [index, turn] of turns.entries()) {
    requests.push(
      await agyRecordedRequest(live, sessionId, harness.root, turn.own, turn.source, turn.context)
    )
    await seedCompletedNativeTurn(live, {
      sessionId,
      clientMessageId: `op-${index + 1}`,
      prompt: turn.own,
      reply: `Reply ${index + 1}.`,
      turnIndex: index + 1
    })
  }
  const cursor = live.cursor()
  await live.close()
  const transcript = requests.flatMap((request, index) => [
    userLine(index * 2, request),
    replyLine(index * 2 + 1, `Reply ${index + 1}.`)
  ])
  return { requests, transcript, cursor }
}

const userItemIds = (items: Awaited<ReturnType<Harness['readItems']>>) =>
  items.flatMap((item) =>
    item.body.kind === 'message' && item.body.role === 'user' ? [item.itemId] : []
  )

it('keeps native turns whose Orca context went to agy as separate blocks', async () => {
  const sessionId = 'session-59497-context-blocks'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const { requests, transcript, cursor } = await seedRoomTurns(harness, sessionId)
  expect(requests[0]).toContain('so it counts.]\n\nMessage from worker w1:\nItem 3 is done.')
  expect(requests[1]).toMatch(/is gone\.\n\nAnd this scan\?\n@\S+scan\.tiff$/)

  await harness.writeTranscript(transcript)
  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursor)
  expect(userItemIds(await harness.readItems(reopened.journal))).toEqual(['orca:op-1', 'orca:op-2'])
})
