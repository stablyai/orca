import { afterEach, describe, expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendFailedTurn } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { SqlAgentSessionJournal } from '../native-chat/agent-session-journal/store/journal-sql-store'
import { makeTestBot } from './bot.test-fixture'
import { runtimeBotAutomationSessions } from './bot-automation-sessions'
import type { BotRunReconcile } from '../automations/bot-automation-launch'

const HOME = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2200')
const S1 = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2201')
const S2 = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2202')

describe('reconciling superseded background automation runs', () => {
  let rig: QueuedMessageTestRig | undefined
  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    rig = undefined
  })

  async function setup() {
    const current = (rig = await createQueuedMessageTestRig({ sessionId: S1, restartable: true }))
    const ready = (sessionId: string) =>
      eventually(() =>
        expect(current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe(
          'ready'
        )
      )
    await ready(S1)
    const attached = await current.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: S2,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        providerHandle: { kind: 'codex', threadId: `thread-${S2}` }
      })
    )
    expect(attached).toMatchObject({ ok: true })
    await ready(S2)
    const bot = makeTestBot({ id: 'bot-2100', chatSessionId: HOME })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: release reads only the runtime's bots list.
    const runtime = { bots: { list: () => [bot] } } as unknown as OrcaRuntimeService
    setStructuredAgentSessionHost(current.host)
    const sessions = runtimeBotAutomationSessions(runtime)
    const background = (sessionId: string) =>
      current.host.setSessionTabVisibility(sessionId, false, undefined, { background: true })
    await background(S1)
    await background(S2)
    const release = (sessionId: string, reconcile: BotRunReconcile) =>
      sessions.release(sessionId, reconcile)
    const failedBeforeStart = (scheduledFor: number, rerun = false): BotRunReconcile => ({
      automationId: 'auto-1',
      bot,
      scheduledFor,
      rerun,
      succeeded: false,
      notStarted: true
    })
    const succeeded = (scheduledFor: number, rerun = false): BotRunReconcile => ({
      automationId: 'auto-1',
      bot,
      scheduledFor,
      rerun,
      succeeded: true
    })
    return {
      current,
      bot,
      host: current.host,
      store: current.store,
      release,
      failedBeforeStart,
      succeeded
    }
  }

  it('closes a superseded background chat whose opening send was refused before any turn', async () => {
    const { host, store, release, failedBeforeStart, succeeded } = await setup()
    expect(store.getConversation(S1)?.lastTurn).toBeUndefined()
    expect(await (await host.journalReads(S1)).usageLimitCut()).toBeNull()
    await release(S1, failedBeforeStart(100))
    expect(store.isSessionInBackground(S1)).toBe(true)
    await release(S2, succeeded(200))
    expect(store.isSessionInBackground(S1)).toBe(false)
  })

  it('keeps a chat with owner input waiting and retains its tracking until the input clears', async () => {
    const { host, store, release, failedBeforeStart, succeeded } = await setup()
    await release(S1, failedBeforeStart(100))
    const record = store.getRecord(S1)!
    const journal = await SqlAgentSessionJournal.open({
      database: host.deps.journalDatabase,
      identity: {
        sessionId: S1,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: record.provider,
        providerHandle: record.providerHandleChain.at(-1)?.handle ?? null
      }
    })
    await journal.queuedMessages.insert({
      messageId: 'owner-queued',
      body: hostTestMessage('follow up after the refusal')
    })
    await release(S2, succeeded(200))
    expect(store.isSessionInBackground(S1)).toBe(true)
    await journal.queuedMessages.withdraw(['owner-queued'])
    await journal.close()
    await release(S2, succeeded(300))
    expect(store.isSessionInBackground(S1)).toBe(false)
  })

  it('never closes a refused chat the owner reopened and returned to the background', async () => {
    const { host, store, release, failedBeforeStart, succeeded } = await setup()
    await release(S1, failedBeforeStart(100))
    await host.setSessionTabVisibility(S1, true)
    await host.setSessionTabVisibility(S1, false, undefined, { background: true })
    expect(store.getConversation(S1)?.reopenedAt).toBeDefined()
    await release(S2, succeeded(200))
    expect(store.isSessionInBackground(S1)).toBe(true)
  })

  it('never closes a refused chat the owner ran a turn in and returned to the background', async () => {
    const { current, store, release, failedBeforeStart, succeeded } = await setup()
    await release(S1, failedBeforeStart(100))
    const sent = await current.workingSend()
    await current.settleAccepted(sent, 'reply')
    await eventually(() => expect(store.getConversation(S1)?.lastTurn).toBeDefined())
    await release(S2, succeeded(200))
    expect(store.isSessionInBackground(S1)).toBe(true)
  })

  it('leaves an ordinary non-usage-limit failed turn open', async () => {
    const { bot, host, store, release, succeeded } = await setup()
    const { journal } = await host.conversation(S1)
    await appendFailedTurn(
      journal,
      { fence: store.getRecord(S1)!.lease.runtimeFence, name: 'failed-turn' },
      agentSessionFailureFact('providerRejected')
    )
    expect(await journal.reads.usageLimitCut()).toBeNull()
    await release(S1, {
      automationId: 'auto-1',
      bot,
      scheduledFor: 100,
      rerun: false,
      succeeded: false
    })
    await release(S2, succeeded(200))
    expect(store.isSessionInBackground(S1)).toBe(true)
  })

  it('only lets a rerun supersede a refused chat of the same occurrence', async () => {
    const { store, release, failedBeforeStart, succeeded } = await setup()
    await release(S1, failedBeforeStart(100))
    await release(S2, succeeded(100))
    expect(store.isSessionInBackground(S1)).toBe(true)
    await release(S2, succeeded(100, true))
    expect(store.isSessionInBackground(S1)).toBe(false)
  })
})
