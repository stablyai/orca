import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import type { ProviderRelayInfo } from '../../../../daemon/protocol/daemon-provider-relay-protocol'
import {
  installProviderRelayRoute,
  launchRelayedProviderProcess,
  providerRelayRunLiveness,
  registerReattachableProviderRelayAgent,
  setProviderRelayRunPlacement
} from '../../../../provider-relay/app-provider-relays'
import {
  attached,
  reattachedChildren
} from '../../../../provider-relay/provider-relay-attached-agents'
import { providerRelayRebinding } from '../../../../provider-relay/provider-relay-kept-rebind'
import { forgetListedProviderRelayChat } from '../../../../provider-relay/provider-relay-launch-inventory'
import { invalidateProviderRelayLookup } from '../../../../provider-relay/provider-relay-targeted-lookup'
import * as attribution from '../../../../runtime/agent-session/records/agent-session-runtime-attribution'
import * as backgroundStartHold from '../../../../runtime/agent-session/records/agent-session-background-start-hold'
import { continueStructuredAgentSessionsAtLaunch } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { releaseStoredAgentSessionOwnerAfterSurfaceClose } from '../../../../runtime/agent-session/ownership/agent-session-surface-release-transition'
import { closeStructuredAgentSessionChild } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { readTestJournalSnapshot } from '../../../agent-session-journal/chat-reads/journal-observation.test-support'
import { StructuredAgentSessionKeptOpens } from '../../delivery/structured-agent-session-kept-open-reconciler'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import { forgetOwedAgentStop } from '../../termination/structured-agent-session-owed-agent-stop'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { INSTANCE, daemon, relay } from './provider-relay-kept-run.test-fixture'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  attached.delete(SESSION)
  setStructuredAgentSessionHost(null)
  installProviderRelayRoute(null)
  forgetListedProviderRelayChat(SESSION)
  invalidateProviderRelayLookup(INSTANCE)
  forgetOwedAgentStop(SESSION)
  await rig?.dispose()
  rig = undefined
})

async function turnState(current: QueuedMessageTestRig) {
  const { items } = await readTestJournalSnapshot(current.journal())
  return items.flatMap(({ body }) => (body.kind === 'turn' ? [body.state] : []))
}

/** A visible chat whose turn runs under a daemon's relay, before Orca restarts. */
async function relayedWorkingChat(relayId: string) {
  registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
  const current = await createQueuedMessageTestRig({
    restartable: true,
    acquiredProcess: { pid: process.pid, processStartTimeMs: null },
    probeOwner: async () => ({ outcome: 'identity-matched', matchedOn: ['spawn-token'] }),
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        setProviderRelayRunPlacement(input.identity.sessionId, {
          kind: 'relayed',
          relayId,
          daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 }
        })
        return adapter.acquire(input)
      }
    })
  })
  rig = current
  const sent = await current.workingSend()
  await current.settleAccepted(sent, 'cut')
  current.providerEvents().appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'cut-turn', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'cut-turn',
      userItemId: agentJournalSubmissionKey(sent),
      state: 'running',
      startedAt: HOST_TEST_NOW
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await current.store.setSessionTabVisibility(SESSION, true)
  return current
}

async function restartUnder(current: QueuedMessageTestRig, client: ReturnType<typeof daemon>) {
  installProviderRelayRoute({
    current: async () => null,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
  vi.spyOn(attribution, 'agentSessionRuntimeIncarnation').mockReturnValue('next-run')
  await current.crashRestartHostFromDisk()
}

it('settles the turn of a reopened chat whose unanswered close still ended its agent', async () => {
  const current = await relayedWorkingChat('r-1')

  let listed: ProviderRelayInfo[] = [{ ...relay('r-1'), chatKey: SESSION }]
  let silent = false
  const client = daemon(INSTANCE, () => listed)
  const answer = client.request.bind(client)
  const requests = vi.spyOn(client, 'request').mockImplementation((type, ...rest) => {
    if (silent && type === 'relayClose') {
      return Promise.reject(new Error('relayClose timed out'))
    }
    if (silent && type === 'relayList') {
      // Back for the close's last check, while the agent is still ending.
      silent = false
      return Promise.reject(new Error('relayList timed out'))
    }
    return answer(type, ...rest)
  })
  await restartUnder(current, client)
  await current.host.conversation(SESSION)
  expect(await turnState(current)).toEqual(['running'])

  // The second round: a close after a reopen reports its own failure, not the first close's.
  for (let round = 0; round < 2; round += 1) {
    await current.store.setSessionTabVisibility(SESSION, false)
    silent = true
    await expect(current.host.close(SESSION, 'user-close')).rejects.toThrow('stop-provider-child')
    await current.store.setSessionTabVisibility(SESSION, true)
    requests.mockClear()
    client.connectedListeners.each((hello) => hello())
    // The chat's own check and the remembered stop's look.
    await eventually(() => expect(requests).toHaveBeenCalledTimes(2))
    expect(await turnState(current)).toEqual(['running'])
  }
  listed = []
  client.connectedListeners.each((hello) => hello())

  await eventually(async () => expect(await turnState(current)).toEqual(['interrupted']))
})

/** Orca restarted before the daemon listed the chat's agent; `daemonState` says how it answers. */
async function unlistedKeptChat(connectionLost = false, relayId = 'r-unlisted') {
  const current = await relayedWorkingChat(relayId)
  if (connectionLost) {
    await releaseStoredAgentSessionOwnerAfterSurfaceClose(current.store, {
      sessionId: SESSION,
      expectedFence: current.store.getRecord(SESSION)!.lease.runtimeFence,
      now: HOST_TEST_NOW,
      outcomeLost: true
    })
  }
  const listed: ProviderRelayInfo[] = [{ ...relay(relayId), chatKey: SESSION }]
  const daemonState = {
    silent: true,
    listed,
    beforeList: async (): Promise<void> => {},
    beforeClose: async (): Promise<void> => {}
  }
  const client = daemon(INSTANCE, () => daemonState.listed)
  const answer = client.request.bind(client)
  const closeRequests: string[] = []
  vi.spyOn(client, 'request').mockImplementation(async (type, ...rest) => {
    if (type === 'relayList') {
      await daemonState.beforeList()
    }
    if (type === 'relayClose') {
      closeRequests.push(type)
      await daemonState.beforeClose()
    }
    if (daemonState.silent) {
      throw new Error(`${type} timed out`)
    }
    if (type === 'relayClose') {
      daemonState.listed = []
      return { closed: true }
    }
    return answer(type, ...rest)
  })
  await restartUnder(current, client)
  await current.store.backfillBackgroundSessions(() => false)
  setStructuredAgentSessionHost(current.host)
  return { current, client, daemonState, closeRequests }
}

it.each(['its owner is unproven', 'its connection was lost'])(
  'never reports a worker stopped while its daemon is silent and %s',
  async (when) => {
    const { client, daemonState } = await unlistedKeptChat(when === 'its connection was lost')
    // The remembered stop's own retry waits behind each close.
    daemonState.beforeList = async () => client.connectedListeners.each((hello) => hello())

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(
        await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
      ).toMatchObject({ stopped: false, closeAttempted: true })
    }
  }
)

it('reports a worker stopped when its agent exited but recording the exit failed', async () => {
  const current = await relayedWorkingChat('r-1')
  setStructuredAgentSessionHost(current.host)
  const generation = vi
    .spyOn(current.journal().reads, 'generation')
    .mockRejectedValueOnce(new Error('journal read failed'))

  expect(
    await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
  ).toMatchObject({ stopped: true })
  expect(generation).toHaveBeenCalled()
})

it('reports a worker stopped when its held agent is gone but settling its messages failed', async () => {
  const { current, daemonState } = await unlistedKeptChat(true, 'r-gone')
  await current.host.conversation(SESSION)
  daemonState.silent = false
  daemonState.listed = []
  let turnsAtFailure: string[] = []
  vi.spyOn(current.journal(), 'markQueueReopen').mockImplementation(async () => {
    turnsAtFailure = await turnState(current)
    throw new Error('journal write failed')
  })

  expect(
    await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
  ).toMatchObject({ stopped: true })
  expect(turnsAtFailure).toEqual(['interrupted'])
})

it.each(['before the queued close runs', 'during its liveness check'])(
  'keeps the agent of a chat reopened %s',
  async (when) => {
    const { current, daemonState, closeRequests } = await unlistedKeptChat()
    daemonState.silent = false
    await current.store.setSessionTabVisibility(SESSION, false)
    const reopen = async () => {
      daemonState.beforeList = async () => {}
      await current.store.setSessionTabVisibility(SESSION, true)
    }

    if (when === 'during its liveness check') {
      daemonState.beforeList = reopen
      await current.host.close(SESSION, 'user-close')
    } else {
      let close: Promise<void> | undefined
      await current.host.serialize(SESSION, async () => {
        close = current.host.close(SESSION, 'user-close')
        await reopen()
      })
      await close
    }

    expect(current.store.isSessionExplicitlyClosed(SESSION)).toBe(false)
    expect(closeRequests).toEqual([])
  }
)

it('settles the turn of a chat reopened while its close went unanswered', async () => {
  const { current, client, daemonState } = await unlistedKeptChat(false, 'r-reopened-unanswered')
  daemonState.silent = false
  await current.host.conversation(SESSION)
  await current.store.setSessionTabVisibility(SESSION, false)
  daemonState.beforeClose = async () => {
    daemonState.silent = true
    await current.store.setSessionTabVisibility(SESSION, true)
  }
  await current.host.close(SESSION, 'user-close')
  expect(current.host.hasSession(SESSION)).toBe(true)
  expect(await turnState(current)).toEqual(['running'])

  daemonState.listed = []
  daemonState.silent = false
  client.connectedListeners.each((hello) => hello())

  await eventually(async () => expect(await turnState(current)).toEqual(['interrupted']))
})

it('ends the agent of a chat closed while its daemon was silent once the daemon answers', async () => {
  const { current, client, daemonState, closeRequests } = await unlistedKeptChat()
  await current.store.setSessionTabVisibility(SESSION, false)
  await expect(current.host.close(SESSION, 'user-close')).rejects.toThrow('stop-provider-child')

  daemonState.silent = false
  client.connectedListeners.each((hello) => hello())

  await eventually(() => expect(closeRequests).toEqual(['relayClose']))
  await current.host.conversation(SESSION)
  await eventually(async () => expect(await turnState(current)).toEqual(['interrupted']))
})

const MAIL_SOURCE: AgentMessageSource = {
  kind: 'agent',
  senders: [
    {
      party: {
        address: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        terminalHandle: null,
        orcaSessionId: null
      },
      name: 'Coordinator',
      relation: 'coordinator'
    }
  ],
  orchestration: {
    message: 'mail-notice',
    mailbox: 'orca_session_id:22222222-2222-4222-8222-222222222222',
    dispatchId: null,
    messages: [{ messageId: 'mail-1', runId: 'run-1', from: 'coordinator' }]
  }
}

function providerItemId(agent: 'claude' | 'codex', id: string) {
  return agent === 'claude'
    ? { provider: 'claude' as const, sessionId: HOST_TEST_THREAD, uuid: id }
    : { provider: 'codex' as const, threadId: HOST_TEST_THREAD, turnId: id, ordinal: 0 }
}

function mailAttempt(operationId: string) {
  return {
    mailbox_handle: 'orca_session_id:22222222-2222-4222-8222-222222222222',
    message_id: 'mail-1',
    session_id: SESSION,
    operation_id: operationId
  }
}

/** A relayed Claude or Codex worker restarted while its terminal daemon is silent. */
async function silentDaemonMailChat(
  agent: 'claude' | 'codex',
  options?: {
    relayId?: string
    failOpenAfterPublish?: () => boolean
  }
) {
  const relayId = options?.relayId ?? `r-mail-${agent}`
  const relayAgent = agent === 'claude' ? 'claude-test' : 'codex-test'
  registerReattachableProviderRelayAgent(relayAgent, { provider: agent })
  vi.spyOn(attribution, 'agentSessionRuntimeIncarnation').mockReturnValue('run-1')
  const daemonState: {
    mode: 'silent' | 'hang' | 'answer'
    listed: ProviderRelayInfo[]
    listCalls: number
  } = {
    mode: 'silent',
    listed: [{ ...relay(relayId), agent: relayAgent, chatKey: SESSION }],
    listCalls: 0
  }
  let routeActive = false
  let now = HOST_TEST_NOW
  const current = await createQueuedMessageTestRig({
    ...(agent === 'claude' ? { agent: 'claude' as const } : {}),
    restartable: true,
    recoveryCapsule: true,
    now: () => now,
    acquiredProcess: { pid: process.pid, processStartTimeMs: null },
    probeOwner: async () =>
      daemonState.listed.length > 0
        ? { outcome: 'indeterminate', reason: 'owner kept running under the terminal host' }
        : { outcome: 'pid-absent' },
    hostDeps: { stopOwnerProcess: vi.fn() },
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        if (routeActive) {
          if (providerRelayRebinding(input.identity.sessionId)) {
            setProviderRelayRunPlacement(input.identity.sessionId, {
              kind: 'relayed',
              relayId,
              daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 }
            })
            const acquired = await adapter.acquire(input)
            if (!options?.failOpenAfterPublish?.()) {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rebind checks attached, reattachedChildren, exited and handedOff
              const child = { relayId, exited: null, handedOff: false } as never
              attached.set(input.identity.sessionId, child)
              reattachedChildren.add(child)
            }
            return acquired
          }
          await launchRelayedProviderProcess(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the run gate runs here
            {} as never,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: gate reads only chatKey and only
            { chatKey: input.identity.sessionId, only: 'spawn' } as never
          )
        }
        setProviderRelayRunPlacement(input.identity.sessionId, {
          kind: 'relayed',
          relayId,
          daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 }
        })
        return adapter.acquire(input)
      },
      open: async (input) => {
        if (options?.failOpenAfterPublish?.()) {
          throw new Error('reattach open failed')
        }
        return adapter.open(input)
      }
    })
  })
  rig = current
  const sent = await current.workingSend()
  await current.host.mutations.settleLateDispatch({
    sessionId: SESSION,
    clientMessageId: sent,
    providerIdentity: providerItemId(agent, 'turn-user')
  })
  current.providerEvents().appendItem(
    providerItemId(agent, 'cut-turn'),
    {
      kind: 'turn',
      turnId: 'cut-turn',
      userItemId: agentJournalSubmissionKey(sent),
      state: 'running',
      startedAt: HOST_TEST_NOW
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await eventually(async () => expect(await turnState(current)).toEqual(['running']))
  await current.store.setSessionTabVisibility(SESSION, true)

  const client = daemon(INSTANCE, () => daemonState.listed)
  const answer = client.request.bind(client)
  vi.spyOn(client, 'request').mockImplementation(async (type, ...rest) => {
    if (type === 'relayList') {
      daemonState.listCalls += 1
      if (daemonState.mode === 'hang') {
        return new Promise(() => {})
      }
      if (daemonState.mode === 'silent') {
        throw new Error('relayList timed out')
      }
    }
    return answer(type, ...rest)
  })

  const restart = async (incarnation: string, stopPrevious = false) => {
    if (stopPrevious) {
      current.host.stopDelivery()
    }
    attached.delete(SESSION)
    forgetListedProviderRelayChat(SESSION)
    invalidateProviderRelayLookup(INSTANCE)
    routeActive = true
    now += 100
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [client],
      appVersion: 'test',
      idleStopMs: () => null
    })
    vi.spyOn(attribution, 'agentSessionRuntimeIncarnation').mockReturnValue(incarnation)
    await current.crashRestartHostFromDisk()
  }

  await restart('run-2')
  await current.host.conversation(SESSION)
  current.dispatch.mockClear()
  return { current, client, daemonState, restart, now: () => now }
}

it.each([
  ['claude', 'dead-resume-off'],
  ['claude', 'dead-resume-on'],
  ['claude', 'alive'],
  ['codex', 'dead-resume-off'],
  ['codex', 'dead-resume-on'],
  ['codex', 'alive']
] as const)(
  'queues %s mail during daemon silence across a second restart (%s)',
  async (agent, outcome) => {
    const { current, daemonState, restart } = await silentDaemonMailChat(agent, {
      relayId: `r-2nd-${agent}-${outcome}`
    })
    const fence = current.store.getRecord(SESSION)!.lease.runtimeFence
    const mail = current.send('check orchestration mail', 'queue-if-active', {
      internal: true,
      from: MAIL_SOURCE,
      fence
    })
    const mailResult = await mail.result
    expect(mailResult).toMatchObject({
      ok: true,
      value: { queued: { messageId: mail.id, state: 'waiting' } }
    })
    expect(current.dispatch).not.toHaveBeenCalled()

    await restart('run-3', true)
    daemonState.mode = 'answer'
    daemonState.listed = outcome === 'alive' ? daemonState.listed : []
    if (outcome === 'alive') {
      expect(
        await providerRelayRunLiveness(current.store.getRecord(SESSION)!, { fresh: true })
      ).toBe('kept')
    } else {
      current.dispatch.mockImplementation(async (input) =>
        input.body.origin === 'restart-continuation'
          ? { state: 'accepted', providerIdentity: providerItemId(agent, 'turn-continued') }
          : { state: 'admitted' }
      )
    }

    let rebound: string | undefined
    const launch = await continueStructuredAgentSessionsAtLaunch({
      restartResume: current.host.restartResume,
      store: current.store,
      startedAt: Date.now() - 60_000,
      previousRunStartedAt: async () => 1,
      resumeWorkOnRestart: () => outcome === 'dead-resume-on',
      keptRunning: async () => (outcome === 'alive' ? new Set([SESSION]) : new Set()),
      rebindKeptAgent: async (id) => {
        const result = await current.host.mutations.rebindKeptAgent(id)
        rebound = result
        return result
      }
    })
    await launch.goneCut

    const mailDispatches = () =>
      current.dispatch.mock.calls.filter(([input]) =>
        input.body.blocks.some(
          (block) => block.type === 'text' && block.text.includes('check orchestration mail')
        )
      )

    if (outcome === 'alive') {
      expect(rebound).toBe('attached')
      await eventually(() => expect(mailDispatches()).toHaveLength(1))
      expect(await turnState(current)).toEqual(['running'])
    } else if (outcome === 'dead-resume-off') {
      expect(await current.restartOffers()).toHaveLength(1)
      expect(mailDispatches()).toHaveLength(0)
      expect(await current.drafts()).toEqual([{ messageId: mail.id, state: 'waiting' }])
      await current.host.restartResume.continueAfterRestart([SESSION], 'client-1')
      await eventually(() => expect(mailDispatches()).toHaveLength(1))
      expect(current.dispatch.mock.calls[0]![0].body.origin).toBe('restart-continuation')
    } else {
      expect(launch.continued.has(SESSION)).toBe(true)
      await eventually(() => expect(mailDispatches()).toHaveLength(1))
      expect(current.dispatch.mock.calls[0]![0].body.origin).toBe('restart-continuation')
    }
  }
)

it.each(['claude', 'codex'] as const)(
  'lets a person pass waiting %s mail during daemon silence without stalling serialize',
  async (agent) => {
    const { current, daemonState } = await silentDaemonMailChat(agent, {
      relayId: `r-person-${agent}`
    })
    daemonState.mode = 'hang'
    const fence = current.store.getRecord(SESSION)!.lease.runtimeFence
    const mail = current.send('waiting mail', 'queue-if-active', {
      internal: true,
      from: MAIL_SOURCE,
      fence
    })
    expect(await mail.result).toMatchObject({
      ok: true,
      value: { queued: { messageId: mail.id, state: 'waiting' } }
    })
    // Drain must park immediately on unknown/rebinding without holding serialize on relayList.
    expect(await current.host.serialize(SESSION, async () => 'free')).toBe('free')

    daemonState.mode = 'silent'
    const person = current.send('person message', 'queue-if-active', { fence })
    const personResult = await person.result
    expect(personResult).toMatchObject({
      ok: true,
      value: { submission: { clientMessageId: person.id } }
    })
    await eventually(async () =>
      expect((await current.submission(person.id))?.dispatchState).toBe('rejected')
    )
    expect(await current.drafts()).toEqual([
      { messageId: person.id, state: 'returned' },
      { messageId: mail.id, state: 'waiting' }
    ])
  }
)

it.each(['claude', 'codex'] as const)(
  'drains the first %s mail queued after open once keptOpens settles a dead agent',
  async (agent) => {
    const { current, client, daemonState } = await silentDaemonMailChat(agent, {
      relayId: `r-1st-dead-${agent}`
    })
    const fence = current.store.getRecord(SESSION)!.lease.runtimeFence
    const mail = current.send('first post-open mail', 'queue-if-active', {
      internal: true,
      from: MAIL_SOURCE,
      fence
    })
    expect(await mail.result).toMatchObject({
      ok: true,
      value: { queued: { messageId: mail.id, state: 'waiting' } }
    })

    daemonState.mode = 'answer'
    daemonState.listed = []
    client.connectedListeners.each((hello) => hello())

    await eventually(() =>
      expect(
        current.dispatch.mock.calls.filter(([input]) =>
          input.body.blocks.some(
            (block) => block.type === 'text' && block.text.includes('first post-open mail')
          )
        )
      ).toHaveLength(1)
    )
    expect(await current.drafts()).toEqual([])
  }
)

it.each(['claude', 'codex'] as const)(
  'withdraws waiting %s mail as systemMail on failed or exhausted reattach, but not on WSL distro hold',
  async (agent) => {
    let failOpen = false
    const { current, daemonState } = await silentDaemonMailChat(agent, {
      relayId: `r-failed-${agent}`,
      failOpenAfterPublish: () => failOpen
    })
    const fence = current.store.getRecord(SESSION)!.lease.runtimeFence
    const mail = current.send('retryable mail', 'queue-if-active', {
      internal: true,
      from: MAIL_SOURCE,
      fence
    })
    expect(await mail.result).toMatchObject({
      ok: true,
      value: { queued: { messageId: mail.id, state: 'waiting' } }
    })

    // WSL distro hold (`waits === true`) keeps waiting mail intact.
    daemonState.mode = 'answer'
    vi.spyOn(backgroundStartHold, 'readBackgroundStartHold').mockResolvedValueOnce({
      distro: 'Ubuntu',
      state: 'stopped'
    })
    expect(await current.host.mutations.rebindKeptAgent(SESSION)).toBe('unresolved')
    expect(await current.drafts()).toEqual([{ messageId: mail.id, state: 'waiting' }])

    // Permanent `'failed'` reattach after child publication withdraws waiting mail as systemMail.
    failOpen = true
    expect(await current.host.mutations.rebindKeptAgent(SESSION)).toBe('failed')
    expect(await current.drafts()).toEqual([])
    expect(await current.journal().reads.mailObservation(mailAttempt(mail.id))).toMatchObject({
      state: { kind: 'withdrawn' },
      withdrawal: 'system'
    })

    // Exhausting MAX_REATTACHES via StructuredAgentSessionKeptOpens also withdraws waiting mail.
    const record = current.store.getRecord(SESSION)!
    const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
    daemonState.mode = 'silent'
    invalidateProviderRelayLookup(INSTANCE)
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('unknown')
    const mail2 = current.send('exhausted mail', 'queue-if-active', {
      internal: true,
      from: MAIL_SOURCE,
      fence: current.store.getRecord(SESSION)!.lease.runtimeFence
    })
    expect(await mail2.result).toMatchObject({
      ok: true,
      value: { queued: { messageId: mail2.id, state: 'waiting' } }
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const opens = new StructuredAgentSessionKeptOpens({
      sessions: new Map([[SESSION, session]]),
      serialize: (id, task) => current.host.serialize(id, task),
      trackStart: (start) => start,
      record: () => current.store.getConversation(SESSION) ?? null,
      fence: () => current.store.getConversation(SESSION)?.currentFence,
      settle: async () => {},
      reattachKept: async () => 'unresolved',
      logger: { warn: () => {} }
    })
    try {
      opens.adopted(SESSION, session)
      daemonState.mode = 'answer'
      for (const stepMs of [2_000, 4_000, 8_000, 16_000, 32_000, 64_000]) {
        await vi.advanceTimersByTimeAsync(stepMs)
      }
    } finally {
      opens.dispose()
      vi.useRealTimers()
    }
    await eventually(async () => expect(await current.drafts()).toEqual([]))
    expect(await current.journal().reads.mailObservation(mailAttempt(mail2.id))).toMatchObject({
      state: { kind: 'withdrawn' },
      withdrawal: 'system'
    })
  }
)
