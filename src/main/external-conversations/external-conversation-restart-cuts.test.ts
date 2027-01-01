import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { resumeRefusal } from './external-conversation-resume'
import type { StructuredAgentSessionRestartCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'
import type { LinkedConversation } from './external-conversation-links'
import {
  restartCutTurnEnds,
  type RestartCutTurnEndsDeps
} from './external-conversation-restart-cuts'

// Only a turn the last run cut, that this start did not continue, and that its conversation heard
// ends; never a live one, and never a turn of this start (its id fences the end).
const STARTED_AT = 1_800_000_000_000
const CUT: StructuredAgentSessionRestartCut = { cause: 'quit', turnId: 'turn-1' }
const linked: LinkedConversation = {
  workspace: { worktreeId: 'wt-1', sshHostId: null },
  link: {
    source: 'slack',
    externalId: 'C1:111.222',
    sessionId: 'chat-1',
    agent: 'claude',
    paneKey: 'pane-1',
    createdAt: 1,
    bot: { kind: 'bot', botId: 'bot-1' }
  }
}
const delivered: AgentJournalRenderItem = {
  itemId: 'm-1',
  sequence: 1,
  revision: 1,
  observedAt: 1,
  body: {
    kind: 'message',
    role: 'user',
    blocks: [],
    origin: 'connector',
    connectorConversation: { source: 'slack', externalId: 'C1:111.222' }
  }
}

function ends(overrides: Partial<RestartCutTurnEndsDeps> = {}) {
  return restartCutTurnEnds({
    cutByLastRun: new Set(['chat-1']),
    linksFor: (sessionId) => (sessionId === 'chat-1' ? [linked] : []),
    open: async () => null,
    offeredCuts: async () => new Map(),
    cutOf: async () => CUT,
    openerOf: async () => delivered,
    startedAt: STARTED_AT,
    now: () => STARTED_AT + 5_000,
    ...overrides
  })
}

describe('restartCutTurnEnds', () => {
  it.each([true, false])(
    'waits for automatic recovery before ending a linked turn (continued %s)',
    async (continued) => {
      const retry = Promise.withResolvers<boolean>()
      const ended: string[] = []
      expect(
        await ends({
          startRetryResult: () => retry.promise,
          onDismissed: (listen) => listen([{ sessionId: 'chat-1', cut: CUT }]),
          onDeferredEnd: (event) => ended.push(event.stopReason ?? '')
        })
      ).toEqual([])
      expect(ended).toEqual([])
      retry.resolve(continued)
      await new Promise((resolve) => setImmediate(resolve))
      expect(ended).toEqual(continued ? [] : ['interruption'])
    }
  )

  it('ends a linked chat the restart cut and nothing continued, once, as interrupted', async () => {
    expect(await ends()).toEqual([
      {
        kind: 'turn-ended',
        conversation: { source: 'slack', externalId: 'C1:111.222' },
        worktreeId: 'wt-1',
        paneKey: 'pane-1',
        turnId: STARTED_AT,
        stopReason: 'interruption',
        at: STARTED_AT + 5_000
      }
    ])
  })

  it('ends nothing whose agent may still be running, or whose turn its conversation never heard', async () => {
    expect(await ends({ cutOf: async () => ({ ...CUT, exitUnproven: true }) })).toEqual([])
    expect(await ends({ openerOf: async () => undefined })).toEqual([])
  })
})

// Over the real chat host and journal: a wrong yes runs work a person stopped or replaced.
describe('Resume of a request its agent died in', () => {
  let rig: QueuedMessageTestRig
  beforeEach(async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
  })
  afterEach(() => rig.dispose())

  const ask = async () => {
    const id = await rig.workingSend({ internal: true, personsMessage: true })
    await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
    return id
  }
  const openTurn = async (id: string) => {
    await rig.settleAccepted(id, id)
    await rig.journal().appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
      {
        kind: 'turn',
        turnId: `turn-of-${id}`,
        startedAt: HOST_TEST_NOW,
        userItemId: agentJournalSubmissionKey(id),
        state: 'running'
      },
      {
        fence: rig.store.requireWritableRecord(HOST_TEST_SESSION).lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
  }
  const agentProcess = () =>
    rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.child!
  const die = (child = agentProcess()) =>
    rig.host.handleAdapterEvent({
      type: 'ended',
      sessionId: HOST_TEST_SESSION,
      fence: child.fence,
      acquisitionGeneration: child.generation!,
      cause: 'unexpected-exit',
      reason: 'killed'
    })
  const end = async (id: string, shape: string) => {
    if (shape === 'open turn') {
      await openTurn(id)
    }
    await die()
  }
  const press = async () =>
    (await resumeRefusal(
      { resume: true },
      { ensure: async () => rig.host, current: () => rig.host, onChanged: () => () => {} },
      HOST_TEST_SESSION
    )) === null

  it.each(['open turn', 'no turn'])('continues the request that ended with: %s', async (shape) => {
    const first = await ask()
    await end(first, shape)
    expect(await press()).toBe(true)
  })

  it.each(['open turn', 'no turn'])(
    'refuses once a newer message was refused after: %s',
    async (shape) => {
      const first = await ask()
      await end(first, shape)
      const newer = await ask()
      await rig.settleRejected(newer, 'refused')
      expect((await rig.submission(newer))!.dispatchState).toBe('rejected')
      expect(await press()).toBe(false)
    }
  )

  it('refuses while the queue stands on a Stop of a newer message', async () => {
    const first = await ask()
    await openTurn(first)
    await die()
    await ask()
    await rig.stop()
    expect((await rig.journal().queuedMessages.pauses())[0]?.reason).toBe('stopped')
    expect(await press()).toBe(false)
  })

  it('refuses when a Stop lands while the press is being checked', async () => {
    const first = await ask()
    await openTurn(first)
    await die()
    const { queuedMessages } = rig.journal()
    const pauses = queuedMessages.pauses.bind(queuedMessages)
    let reads = 0
    vi.spyOn(queuedMessages, 'pauses').mockImplementation(async () =>
      (reads += 1) < 2 ? pauses() : [{ reason: 'stopped', since: null }]
    )
    expect(await press()).toBe(false)
    expect(reads).toBe(2)
  })

  it('refuses a stopped request whose agent then died before its turn', async () => {
    await ask()
    const child = agentProcess()
    void rig.stop().catch(() => {})
    await eventually(async () =>
      expect((await rig.journal().queuedMessages.pauses())[0]?.reason).toBe('stopped')
    )
    await die(child).catch(() => {})
    expect(await press()).toBe(false)
  })

  it('continues when a follow-up died with the turn', async () => {
    const first = await ask()
    await openTurn(first)
    rig.send('also this', undefined, { internal: true, personsMessage: true })
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
    const { clientMessageId } = rig.dispatch.mock.calls[1]![0]
    await eventually(async () =>
      expect((await rig.submission(clientMessageId))?.handedOverAt).toBeDefined()
    )
    await die()
    // The handover can still own the follow-up when the child exits.
    await vi.waitUntil(async () => (await rig.submission(clientMessageId))?.resolvedAt != null, {
      timeout: 10_000
    })
    expect(await press()).toBe(true)
  })
})
