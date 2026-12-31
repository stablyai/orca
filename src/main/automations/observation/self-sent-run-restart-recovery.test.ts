import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { botMessageBody } from '../../bots/runs/bot-run-message-body'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { appendUsageLimitedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import type { StructuredAgentSessionHostDeps } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { earlierRunWaitsInChat } from '../dispatch/earlier-run-waits'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { selfSentRunReceipt, sendRunPromptKeptAtRestart } from './self-sent-run-restart-recovery'

// Orca quit while a self-sent run's prompt waited for its agent to start: after the restart, the run finds
// its chat by the prompt's id and sends the kept prompt exactly once, however often recovery runs.
let rig: QueuedMessageTestRig | null = null
const live = new AbortController().signal
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
})
afterEach(async () => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = null
})

const run = { id: 'run-1', createdAt: NOW, chatSessionId: SESSION } satisfies Partial<AutomationRun>
const messageId = automationRunOperationId(run, 'run-message')
const prompt = 'Daily: report.'
const body = botMessageBody(prompt, {
  memorySource: 'Automation Daily',
  automationRun: {
    runId: run.id,
    automation: {
      id: 'daily',
      name: 'Daily',
      enabled: true,
      nextRunAt: NOW,
      updatedAt: NOW,
      dtstart: NOW,
      rrule: 'FREQ=DAILY',
      workspaceId: 'folder:f1'
    },
    trigger: 'scheduled',
    instructionsLength: prompt.length
  }
})

/** The run's prompt, sent as the run sends it: under its run-derived id, queued behind any turn. */
async function sendRunPrompt(chat: QueuedMessageTestRig): Promise<void> {
  const fields = { body: agentSessionMessagePayload(body), delivery: 'queue-if-active' as const }
  const sent = await chat.host.send(
    { callerKey: 'bot-chat:daily' },
    {
      envelope: chat.envelope(fields, 'agentSession.send', messageId),
      ...fields,
      body
    }
  )
  expect(sent).toMatchObject({ ok: true })
}

/** Orca quit while the run's prompt waited for its agent to start. */
async function quitBeforeTheAgentGotIt(
  hostDeps?: Partial<StructuredAgentSessionHostDeps>
): Promise<QueuedMessageTestRig> {
  const chat = await createQueuedMessageTestRig({
    hostDeps,
    starting: true,
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' })
  })
  rig = chat
  await sendRunPrompt(chat)
  await chat.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(chat.host)
  return chat
}

function runtimeOf(chat: QueuedMessageTestRig): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the runtime calls recovery makes
  return {
    parts: {
      host: {
        openAgentSessionRecordStore: async () => chat.store
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} }
    }
  } as unknown as OrcaRuntimeService
}

async function sendsOf(chat: QueuedMessageTestRig) {
  return (await chat.journal().reads.input({ kind: 'linked-to', messageId })).submissions
}

it('sends a run prompt kept at restart once, straight from a cold start', async () => {
  const chat = await quitBeforeTheAgentGotIt()
  const runtime = runtimeOf(chat)
  // Nothing has opened the chat since the restart: recovery's own reads must find and open it.
  expect(await selfSentRunReceipt(runtime, run)).toMatchObject({ kind: 'chat', sessionId: SESSION })
  expect(await selfSentRunReceipt(runtime, { id: 'run-2', createdAt: NOW })).toBeNull()
  await Promise.all([
    sendRunPromptKeptAtRestart(runtime, run, live),
    sendRunPromptKeptAtRestart(runtime, run, live)
  ])
  await sendRunPromptKeptAtRestart(runtime, run, live)
  expect(await chat.journal().reads.submission(messageId)).toMatchObject({
    rejection: { kind: 'hostRestarted' }
  })
  const sends = await sendsOf(chat)
  expect(sends).toHaveLength(1)
  expect(sends[0]?.source).toBeUndefined()
  expect(await chat.journal().queuedMessages.get(messageId)).toMatchObject({
    state: 'dispatched',
    unattended: true,
    consumedAs: sends[0]?.clientMessageId
  })
})

// Sent, a paused bot's automation would run with bots off, where nobody can see or resume the bot.
it('keeps a prompt waiting in a chat that takes only what a person sends', async () => {
  const pause = { on: false }
  const chat = await quitBeforeTheAgentGotIt({
    chatPaused: (_sessionId, _founding, fromPerson) => pause.on && !fromPerson
  })
  pause.on = true
  await sendRunPromptKeptAtRestart(runtimeOf(chat), run, live)
  expect(await sendsOf(chat)).toEqual([])
  expect(await chat.drafts()).toMatchObject([{ messageId, state: 'waiting' }])
  pause.on = false
  await sendRunPromptKeptAtRestart(runtimeOf(chat), run, live)
  expect(await sendsOf(chat)).toHaveLength(1)
})

/** Restarts again, as Orca does after the person acted on the kept prompt. */
async function restartAgain(chat: QueuedMessageTestRig): Promise<void> {
  await chat.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(chat.host)
}

it('never resends a kept prompt the person Stopped after recovery sent it', async () => {
  const chat = await quitBeforeTheAgentGotIt()
  chat.holdNextStart()
  await sendRunPromptKeptAtRestart(runtimeOf(chat), run, live)
  expect(await chat.stop()).toMatchObject({ ok: true })
  await restartAgain(chat)
  await sendRunPromptKeptAtRestart(runtimeOf(chat), run, live)
  expect(await sendsOf(chat)).toHaveLength(1)
})

it('never sends a kept prompt while a Stop of a later turn holds the queue', async () => {
  const chat = await quitBeforeTheAgentGotIt()
  const releaseStart = chat.holdNextStart()
  await chat.send('something else').result
  expect(await chat.stop()).toMatchObject({ ok: true })
  await sendRunPromptKeptAtRestart(runtimeOf(chat), run, live)
  const sends = await sendsOf(chat)
  // Teardown waits for a held start.
  releaseStart()
  expect(sends).toEqual([])
})

/** Whether the next slot is skipped for the run already sent to this chat. */
async function nextSlotSkipped(): Promise<boolean> {
  const runs = [{ ...run, trigger: 'scheduled', status: 'dispatched' }]
  const automation = { id: 'daily', bot: { runsIn: 'chat', chat: { sessionId: SESSION } } }
  const input = [{ listAutomationRuns: () => runs }, automation, { ok: true }]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds every field the check reads
  return earlierRunWaitsInChat(...(input as Parameters<typeof earlierRunWaitsInChat>))
}

const hitLimit = (chat: QueuedMessageTestRig, sendId: string) =>
  appendUsageLimitedTurn(chat.journal(), {
    fence: 1,
    name: `limited-${sendId}`,
    userItemId: agentJournalSubmissionKey(sendId),
    resetsAt: NOW + 60_000
  })

// Skipping behind a held queue would end the automation for good: only its next run gets it going.
it.each(['failed turn', 'Stop'])('never counts a run a %s holds as waiting', async (end) => {
  rig = await createQueuedMessageTestRig()
  setStructuredAgentSessionHost(rig.host)
  const ahead = await rig.workingSend()
  await sendRunPrompt(rig)
  expect(await nextSlotSkipped()).toBe(true)
  if (end === 'Stop') {
    await rig.stop()
  } else {
    await hitLimit(rig, ahead)
    await rig.settleAccepted(ahead, 'failed')
  }
  expect(await rig.drafts()).toMatchObject([{ messageId, state: 'waiting' }])
  expect(await nextSlotSkipped()).toBe(false)
})

// Another turn's limit taken for the run's own would lose a daily job.
it("skips a slot for the run's own usage limit, never for a later message's", async () => {
  rig = await createQueuedMessageTestRig()
  setStructuredAgentSessionHost(rig.host)
  await sendRunPrompt(rig)
  await hitLimit(rig, messageId)
  await rig.settleAccepted(messageId, 'limited')
  expect(await nextSlotSkipped()).toBe(true)
  await hitLimit(rig, 'later')
  expect(await rig.host.readUsageLimitContinue(SESSION)).toMatchObject({
    turnItemId: expect.stringContaining('later')
  })
  expect(await nextSlotSkipped()).toBe(false)
})
