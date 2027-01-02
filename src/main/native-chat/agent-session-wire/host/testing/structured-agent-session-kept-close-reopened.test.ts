import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import type { ProviderRelayInfo } from '../../../../daemon/protocol/daemon-provider-relay-protocol'
import {
  installProviderRelayRoute,
  launchRelayedProviderProcess,
  providerRelayRunLiveness,
  providerRelayRunUnknown,
  registerReattachableProviderRelayAgent,
  setProviderRelayRunPlacement
} from '../../../../provider-relay/app-provider-relays'
import {
  attached,
  reattachedChildren
} from '../../../../provider-relay/provider-relay-attached-agents'
import {
  KeptProviderRelayUnreachableError,
  providerRelayRebinding
} from '../../../../provider-relay/provider-relay-kept-rebind'
import {
  forgetListedProviderRelayChat,
  keptProviderRelay
} from '../../../../provider-relay/provider-relay-launch-inventory'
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

const TASK_SOURCE: AgentMessageSource = {
  ...MAIL_SOURCE,
  orchestration: { message: 'task', runId: 'run-1', taskId: 'task-1', dispatchId: 'dispatch-1' }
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
    beforeRestart?: (current: QueuedMessageTestRig) => Promise<void>
  }
) {
  const relayId = options?.relayId ?? `r-mail-${agent}`
  const relayAgent = agent === 'claude' ? 'claude-test' : 'codex-test'
  registerReattachableProviderRelayAgent(relayAgent, { provider: agent })
  vi.spyOn(attribution, 'agentSessionRuntimeIncarnation').mockReturnValue('run-1')
  const daemonState: {
    mode: 'silent' | 'hang' | 'answer'
    listed: ProviderRelayInfo[]
  } = {
    mode: 'silent',
    listed: [{ ...relay(relayId), agent: relayAgent, chatKey: SESSION }]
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
            if (!keptProviderRelay(input.identity.sessionId)) {
              throw new KeptProviderRelayUnreachableError(input.identity.sessionId, 'held-by-other')
            }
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

  await options?.beforeRestart?.(current)
  await restart('run-2')
  await current.host.conversation(SESSION)
  current.dispatch.mockClear()
  const fence = current.store.getRecord(SESSION)!.lease.runtimeFence
  return {
    current,
    daemonState,
    restart,
    fence,
    sendMail: (text: string) =>
      current.send(text, 'queue-if-active', { internal: true, from: MAIL_SOURCE, fence }),
    /** The daemon speaks again, and says hello so the waiting chat asks at once. */
    answers: (listed = daemonState.listed) => {
      daemonState.mode = 'answer'
      daemonState.listed = listed
      client.connectedListeners.each((hello) => hello())
    },
    dispatched: (text: string) =>
      current.dispatch.mock.calls.filter(([input]) =>
        input.body.blocks.some((block) => block.type === 'text' && block.text.includes(text))
      )
  }
}

it.each([
  ['codex', 'dead-resume-off'],
  ['claude', 'dead-resume-on'],
  ['codex', 'alive']
] as const)(
  'delivers %s mail sent while the daemon was silent once after a second restart (%s)',
  async (agent, outcome) => {
    const { current, daemonState, restart, sendMail, dispatched } = await silentDaemonMailChat(
      agent,
      { relayId: `r-2nd-${agent}-${outcome}` }
    )
    const mail = sendMail('check mail')
    expect(await mail.result).toMatchObject({ value: { queued: { state: 'waiting' } } })
    expect(current.dispatch).not.toHaveBeenCalled()

    await restart('run-3', true)
    daemonState.mode = 'answer'
    const alive = outcome === 'alive'
    if (alive) {
      await providerRelayRunLiveness(current.store.getRecord(SESSION)!, { fresh: true })
    } else {
      daemonState.listed = []
      current.dispatch.mockImplementation(async (input) =>
        input.body.origin === 'restart-continuation'
          ? { state: 'accepted', providerIdentity: providerItemId(agent, 'turn-continued') }
          : { state: 'admitted' }
      )
    }
    const launch = await continueStructuredAgentSessionsAtLaunch({
      restartResume: current.host.restartResume,
      store: current.store,
      startedAt: Date.now() - 60_000,
      previousRunStartedAt: async () => 1,
      resumeWorkOnRestart: () => outcome === 'dead-resume-on',
      keptRunning: async () => new Set(alive ? [SESSION] : []),
      rebindKeptAgent: (id) => current.host.mutations.rebindKeptAgent(id)
    })
    await launch.goneCut

    if (outcome === 'dead-resume-off') {
      expect(await current.restartOffers()).toHaveLength(1)
      expect(await current.drafts()).toEqual([{ messageId: mail.id, state: 'waiting' }])
      await current.host.restartResume.continueAfterRestart([SESSION], 'client-1')
    }
    await eventually(() => expect(dispatched('check mail')).toHaveLength(1))
    if (alive) {
      expect(await turnState(current)).toEqual(['running'])
    } else {
      expect(current.dispatch.mock.calls[0]![0].body.origin).toBe('restart-continuation')
    }
  }
)

it('lets a person and a Task pass mail waiting for a silent daemon', async () => {
  const { current, daemonState, fence, sendMail } = await silentDaemonMailChat('codex', {
    relayId: 'r-pass'
  })
  daemonState.mode = 'hang'
  const mail = sendMail('waiting mail')
  await mail.result
  // The queue's check must not hold the chat's lane on the daemon's answer.
  expect(await current.host.serialize(SESSION, async () => 'free')).toBe('free')

  daemonState.mode = 'silent'
  const person = current.send('person message', 'queue-if-active', { fence })
  expect(await person.result).toMatchObject({
    value: { submission: { clientMessageId: person.id } }
  })
  await eventually(async () =>
    expect((await current.submission(person.id))?.dispatchState).toBe('rejected')
  )
  const task = current.send('task', 'queue-if-active', { internal: true, from: TASK_SOURCE, fence })
  expect(await task.result).toMatchObject({ value: { submission: { clientMessageId: task.id } } })
  expect(await current.drafts()).toContainEqual({ messageId: mail.id, state: 'waiting' })

  await eventually(async () =>
    expect((await current.submission(task.id))?.dispatchState).toBe('rejected')
  )

  // The same between reattaches, once the daemon says the agent still runs.
  daemonState.mode = 'answer'
  expect(await providerRelayRunLiveness(current.store.getRecord(SESSION)!, { fresh: true })).toBe(
    'kept'
  )
  const again = current.send('person again', 'queue-if-active', { fence })
  expect(await again.result).toMatchObject({ value: { submission: { clientMessageId: again.id } } })
})

it("keeps a person's message behind their own earlier card when it passes mail", async () => {
  const { current, fence } = await silentDaemonMailChat('codex', {
    relayId: 'r-own-card',
    beforeRestart: async (running) => {
      await running.send('mail', 'queue-if-active', { internal: true, from: MAIL_SOURCE }).result
      await running.send('first', 'queue-if-active').result
    }
  })
  expect(await current.send('second', 'queue-if-active', { fence }).result).toMatchObject({
    value: { queued: { state: 'waiting' } }
  })
})

it('delivers the first mail queued after open once its agent is found gone', async () => {
  const { current, sendMail, answers, dispatched } = await silentDaemonMailChat('codex', {
    relayId: 'r-1st-dead'
  })
  await sendMail('first mail').result
  answers([])
  await eventually(() => expect(dispatched('first mail')).toHaveLength(1))
  expect(await current.drafts()).toEqual([])
})

it('delivers waiting mail after a person’s send reached the daemon but could not start', async () => {
  const { current, daemonState, fence, sendMail, answers, dispatched } = await silentDaemonMailChat(
    'codex',
    { relayId: 'r-failed-send' }
  )
  await sendMail('waiting mail').result
  daemonState.mode = 'answer'
  const person = current.send('person message', 'queue-if-active', { fence })
  await person.result
  await eventually(async () =>
    expect((await current.submission(person.id))?.dispatchState).toBe('rejected')
  )
  answers()
  await eventually(() => expect(dispatched('waiting mail')).toHaveLength(1))
})

it('stops waiting as soon as the agent is attached, not at the next retry', async () => {
  const { current, daemonState, sendMail, dispatched } = await silentDaemonMailChat('codex', {
    relayId: 'r-attached'
  })
  await sendMail('waiting mail').result
  const { keptOpens } = current.host.collaboratorsForTests().conversationDelivery
  expect(keptOpens.awaits(SESSION)).toBe(true)
  daemonState.mode = 'answer'
  await providerRelayRunLiveness(current.store.getRecord(SESSION)!, { fresh: true })
  expect(await current.host.mutations.rebindKeptAgent(SESSION)).toBe('attached')
  expect(keptOpens.awaits(SESSION)).toBe(false)
  await eventually(() => expect(dispatched('waiting mail')).toHaveLength(1))
})

it('delivers waiting mail after the daemon falls silent during a failed reattach', async () => {
  let failing = false
  const { daemonState, sendMail, answers, dispatched } = await silentDaemonMailChat('codex', {
    relayId: 'r-silent-again',
    failOpenAfterPublish: () => {
      if (failing) {
        daemonState.mode = 'silent'
      }
      return failing
    }
  })
  await sendMail('waiting mail').result
  failing = true
  answers()
  await eventually(() => {
    expect(daemonState.mode).toBe('silent')
    expect(providerRelayRebinding(SESSION)).toBe(false)
    expect(providerRelayRunUnknown(SESSION)).toBe(true)
  })
  failing = false
  answers()
  await eventually(() => expect(dispatched('waiting mail')).toHaveLength(1))
})

it('hands waiting mail back once a reattach fails, and queues none while nothing will retry', async () => {
  let failing = false
  const { current, daemonState, sendMail, answers } = await silentDaemonMailChat('codex', {
    relayId: 'r-failed',
    failOpenAfterPublish: () => failing
  })
  const mail = sendMail('returned mail')
  await mail.result
  // A chat held for its stopped distro still waits.
  daemonState.mode = 'answer'
  vi.spyOn(backgroundStartHold, 'readBackgroundStartHold').mockResolvedValueOnce({
    distro: 'Ubuntu',
    state: 'stopped'
  })
  expect(await current.host.mutations.rebindKeptAgent(SESSION)).toBe('unresolved')
  expect(await current.drafts()).toEqual([{ messageId: mail.id, state: 'waiting' }])

  failing = true
  answers()
  await eventually(async () => expect(await current.drafts()).toEqual([]))
  expect(await current.journal().reads.mailObservation(mailAttempt(mail.id))).toMatchObject({
    state: { kind: 'withdrawn' },
    withdrawal: 'system'
  })
  const { keptOpens } = current.host.collaboratorsForTests().conversationDelivery
  daemonState.mode = 'silent'
  await eventually(async () => {
    await providerRelayRunLiveness(current.store.getRecord(SESSION)!, { fresh: true })
    expect(keptOpens.awaits(SESSION)).toBe(false)
  })
  expect(await sendMail('later mail').result).toMatchObject({ value: { submission: {} } })
})

it('hands waiting mail back once its agent turns out to be held by another app', async () => {
  const { current, daemonState, sendMail, answers } = await silentDaemonMailChat('codex', {
    relayId: 'r-held-by-other'
  })
  const mail = sendMail('returned mail')
  expect(await mail.result).toMatchObject({ value: { queued: { state: 'waiting' } } })
  answers(daemonState.listed.map((info) => ({ ...info, attached: true })))
  await eventually(async () => expect(await current.drafts()).toEqual([]))
  expect(await current.journal().reads.mailObservation(mailAttempt(mail.id))).toMatchObject({
    withdrawal: 'system'
  })
})

it('hands waiting mail back once its agent has refused every reattach', async () => {
  const { current, daemonState, sendMail } = await silentDaemonMailChat('codex', {
    relayId: 'r-exhausted'
  })
  const mail = sendMail('refused mail')
  expect(await mail.result).toMatchObject({
    value: { queued: { state: 'waiting' } }
  })
  const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const opens = new StructuredAgentSessionKeptOpens({
    sessions: new Map([[SESSION, session]]),
    serialize: (id, task) => current.host.serialize(id, task),
    trackStart: (start) => start,
    record: () => current.store.getConversation(SESSION) ?? null,
    fence: () => undefined,
    settle: async () => {},
    reattachKept: async () => 'unresolved',
    logger: { warn: () => {} }
  })
  try {
    opens.adopted(SESSION, session)
    daemonState.mode = 'answer'
    await vi.advanceTimersByTimeAsync(130_000)
  } finally {
    opens.dispose()
    vi.useRealTimers()
  }
  await eventually(async () => expect(await current.drafts()).toEqual([]))
  expect(await current.journal().reads.mailObservation(mailAttempt(mail.id))).toMatchObject({
    withdrawal: 'system'
  })
})
