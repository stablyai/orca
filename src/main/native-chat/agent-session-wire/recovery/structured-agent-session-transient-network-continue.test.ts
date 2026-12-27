import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { getMainHttpClient } from '../../../network/http-client'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { appendFailedTurn } from '../host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  vi.restoreAllMocks()
})

async function setup() {
  const clock = { now: NOW, enabled: true }
  const probe = vi
    .spyOn(getMainHttpClient(), 'fetch')
    .mockImplementation(async () => new Response(null, { status: 401 }))
  rig = await createQueuedMessageTestRig({
    now: () => clock.now,
    usageLimitAutoContinue: {
      isEnabled: () => false,
      networkContinueEnabled: () => clock.enabled,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const { host, store } = rig
  async function fail(id: string, name: string) {
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
    )
    await store.setSessionTabVisibility(id, false, undefined, { background: true })
    const { journal } = await host.conversation(id)
    await appendFailedTurn(
      journal,
      { fence: store.getRecord(id)!.lease.runtimeFence, name, at: clock.now },
      agentSessionFailureFact('providerResponseFailed', {
        detail: { text: 'ECONNRESET', audience: 'log' }
      })
    )
    await host.flushStreamedEvents(id)
    await host.drainStatusWrites()
    await eventually(() => {
      const { conversationDelivery, runtimeState, sessions } = host.collaboratorsForTests()
      expect(runtimeState.hasDeliveryWork(id)).toBe(false)
      expect(conversationDelivery.hasPendingWake(id)).toBe(false)
      expect(sessions.get(id)?.activityRead).toBeUndefined()
      expect(host.deps.journalDatabase.isSessionActive(id)).toBe(false)
    })
    return journal.reads
  }
  const reads = await fail(SESSION, 'first')
  return { host, store, clock, probe, fail, reads, current: rig }
}

it('shares one probe across tabless chats, backs off and resumes at most two per sweep', async () => {
  const { host, store, clock, probe, fail, reads } = await setup()
  const chats = [reads]
  for (const sessionId of ['session-beta', 'session-gamma']) {
    const params = hostTestAttachParams(null, {
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      providerHandle: { kind: 'codex', threadId: randomUUID() }
    })
    expect(await host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
    chats.push(await fail(sessionId, 'first'))
  }
  const pending = async () =>
    (await Promise.all(chats.map((chat) => chat.pendingSubmissions())))
      .flat()
      .map((send) => send.origin)
  const get = store.getRecord.bind(store)
  const agents = vi.spyOn(store, 'getRecord').mockImplementation((id) => {
    const record = get(id)
    return record && { ...record, provider: 'antigravity' }
  })
  probe.mockRejectedValue(new Error('offline'))
  await host.networkContinue.tick()
  clock.now += 15_000
  await host.networkContinue.tick()
  expect(probe.mock.calls.map(([url]) => url)).toEqual([
    'https://generativelanguage.googleapis.com/'
  ])
  expect(await pending()).toEqual([])
  agents.mockRestore()
  probe.mockImplementation(async () => new Response(null, { status: 404 }))
  clock.now += 15_000
  await host.networkContinue.tick()
  expect(await pending()).toEqual(['host', 'host'])
  expect(probe.mock.calls.map(([url]) => url)).toEqual([
    'https://generativelanguage.googleapis.com/',
    'https://api.openai.com/'
  ])
  clock.now += 15_000
  await host.networkContinue.tick()
  expect(await pending()).toEqual(['host', 'host', 'host'])
})

it('skips unmapped providers without probing an unrelated vendor', async () => {
  const { host, store, probe, reads } = await setup()
  const get = store.getRecord.bind(store)
  let provider: 'pi' | 'grok' = 'pi'
  const agents = vi.spyOn(store, 'getRecord').mockImplementation((id) => {
    const record = get(id)
    return record && { ...record, provider }
  })
  await host.networkContinue.tick()
  expect(probe).not.toHaveBeenCalled()
  expect(await reads.pendingSubmissions()).toEqual([])
  provider = 'grok'
  probe.mockRejectedValueOnce(new Error('offline'))
  await host.networkContinue.tick()
  expect(probe.mock.calls.map(([url]) => url)).toEqual(['https://api.x.ai/'])
  agents.mockRestore()
  await host.networkContinue.tick()
  expect((await reads.pendingSubmissions()).map((send) => send.origin)).toEqual(['host'])
})

it('counts actual host admissions in a rolling window and never continues the same failed turn twice', async () => {
  const { host, clock, current, reads, fail } = await setup()
  for (let index = 0; index < 3; index++) {
    if (index > 0) {
      await fail(SESSION, `turn-${index}`)
    }
    await host.networkContinue.tick()
    const pending = await reads.pendingSubmissions()
    expect(pending.map((send) => send.origin)).toEqual(['host'])
    expect(pending[0]!.submittedAt).toBe(clock.now)
    const id = pending[0]!.clientMessageId
    await eventually(async () => expect((await reads.submission(id))?.handedOverAt).toBeDefined())
    await current.settleAccepted(id, `answer-${index}`)
    await host.networkContinue.tick()
    expect(await reads.pendingSubmissions()).toEqual([])
    clock.now += 60_000
  }
  await fail(SESSION, 'fourth')
  await host.networkContinue.tick()
  expect(await reads.pendingSubmissions()).toEqual([])
  clock.now = NOW + 6 * 60 * 60_000 - 1
  await host.networkContinue.tick()
  expect(await reads.pendingSubmissions()).toEqual([])
  clock.now++
  await host.networkContinue.tick()
  expect((await reads.pendingSubmissions()).map((send) => send.origin)).toEqual(['host'])
})

it('honors a Stop that lands during a successful probe', async () => {
  const { host, current, reads, probe } = await setup()
  let stopped = false
  probe.mockImplementationOnce(async () => {
    stopped = (await current.stop()).ok
    return new Response(null)
  })
  await eventually(async () => {
    await host.networkContinue.tick()
    expect(stopped).toBe(true)
  })
  await host.networkContinue.tick()
  expect(await reads.pendingSubmissions()).toEqual([])
})

it('rechecks the setting and yields to a user send while the probe is outstanding', async () => {
  const { host, clock, current, reads, probe } = await setup()
  host.deps.journalDatabase.setSessionActive(SESSION, true)
  await host.networkContinue.tick()
  expect(probe).not.toHaveBeenCalled()
  host.deps.journalDatabase.setSessionActive(SESSION, false)
  probe.mockImplementationOnce(async () => {
    clock.enabled = false
    return new Response(null)
  })
  await eventually(async () => {
    await host.networkContinue.tick()
    expect(clock.enabled).toBe(false)
  })
  expect(await reads.pendingSubmissions()).toEqual([])
  clock.enabled = true
  probe.mockImplementationOnce(async () => {
    await current.send('Take a different approach').result
    return new Response(null)
  })
  await host.networkContinue.tick()
  expect((await reads.pendingSubmissions()).map((send) => send.origin)).toEqual(['client'])
})
