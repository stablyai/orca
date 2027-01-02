import { afterEach, expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { codexRunningTurnOptions } from '#shared/agent-session/options/codex-message-compiler'
import { parseCodexManagedPermissionRequirements } from '../../../../codex/structured/launch/codex-managed-permission-requirements'
import {
  codexEffectivePermissionMode,
  codexNativeResumeRequirement
} from '../../../../codex/structured/turns/codex-structured-turn-permission'
import { createStructuredMailboxPointerHost } from '../../../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { createFreshInputAdmission } from '../../delivery/structured-agent-session-fresh-input-admission'
import { StructuredAgentSessionInputNotAdmitted } from '../../delivery/structured-agent-session-input-admission'
import { captureCodexSteeringInputs } from '../../options/structured-agent-session-message-options'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// Codex's steer carries no settings: a message choosing another effort than its turn needs a new one.
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

/** The card as clients see it: waiting, and never drawn as a steer into the running turn. */
async function expectWaitingCard(current: QueuedMessageTestRig, messageId: string) {
  expect(await current.journal().queuedMessages.get(messageId)).toMatchObject({
    state: 'waiting',
    deliveryMode: 'queue'
  })
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  const card = page.ok ? page.page.queuedMessages?.find((m) => m.messageId === messageId) : null
  expect(card).toMatchObject({ state: 'waiting' })
  expect(card).not.toHaveProperty('steers')
}

async function expectSentWithEffort(current: QueuedMessageTestRig, id: string, effort: string) {
  await eventually(async () =>
    expect(await current.handoff(id)).toMatchObject({
      options: { effort },
      handedOverAt: expect.any(Number)
    })
  )
}

/** Opens the running turn of a send the queue handed over while the agent was starting, as Codex
 *  does: the turn starts before its opener settles, so the chat never looks idle in between. */
async function openTurnFor(current: QueuedMessageTestRig, submissionId: string) {
  const id = { provider: 'codex' as const, threadId: THREAD, turnId: 'opened-turn', ordinal: 0 }
  const userItemId = agentJournalSubmissionKey(submissionId)
  const turn = { kind: 'turn' as const, turnId: 'opened-turn', userItemId, startedAt: NOW }
  const place = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  await current.journal().appendItem(id, { ...turn, state: 'running' }, place)
  await current.settleAccepted(submissionId, 'opening')
  return () =>
    current
      .journal()
      .appendItem(
        id,
        { ...turn, state: 'completed', completedAt: NOW + 1, outcome: 'success' },
        place
      )
}

it('holds Send now while the queue opens a turn, then requeues a mismatched steer while a matching one joins', async () => {
  const current = await createQueuedMessageTestRig({ reportsEffort: 'xhigh', starting: true })
  rig = current
  await current.host.history({ sessionId: SESSION, direction: 'tail' })
  const insert = (messageId: string, effort: string) =>
    current.journal().queuedMessages.insert({
      messageId,
      body: hostTestMessage(messageId),
      unattended: false,
      deliveryMode: 'queue',
      options: { effort },
      optionsAgent: 'codex'
    })
  await insert('opener', 'xhigh')
  await eventually(async () =>
    expect(await current.journal().queuedMessages.get('opener')).toMatchObject({
      state: 'dispatched'
    })
  )
  await insert('mismatched', 'high')
  await insert('matching', 'xhigh')
  await insert('returned', 'xhigh')
  await current.journal().queuedMessages.returnStopped(['returned'])

  // The opener's turn has not started: other settings wait for it, the opener's own hand over.
  expect(await current.sendNow('mismatched')).toMatchObject({ ok: true })
  expect(await current.journal().queuedMessages.get('mismatched')).toMatchObject({
    state: 'waiting',
    deliveryMode: 'steer'
  })
  expect(await current.sendNow('matching')).toMatchObject({ ok: true })
  expect(await current.journal().queuedMessages.get('matching')).toMatchObject({
    state: 'dispatched'
  })
  // A returned card never waits as a steer, so its Retry still sends while the turn opens.
  expect(await current.sendNow('returned')).toMatchObject({ ok: true })
  expect(await current.journal().queuedMessages.get('returned')).not.toMatchObject({
    state: 'returned'
  })

  await current.proveStart()
  await expectSentWithEffort(current, 'opener', 'xhigh')
  const finish = await openTurnFor(current, await current.handoffId('opener'))
  await expectSentWithEffort(current, 'returned', 'xhigh')
  await current.settleAccepted(await current.handoffId('returned'), 'returned')
  await expectSentWithEffort(current, 'matching', 'xhigh')
  await current.settleAccepted(await current.handoffId('matching'), 'matching')
  await eventually(() => expectWaitingCard(current, 'mismatched'))

  await finish()
  await expectSentWithEffort(current, 'mismatched', 'high')
})

it('keeps a retried card of another effort for its own turn when the queue is opening one', async () => {
  const current = await createQueuedMessageTestRig({ reportsEffort: 'xhigh', starting: true })
  rig = current
  await current.host.history({ sessionId: SESSION, direction: 'tail' })
  for (const [messageId, effort] of [
    ['opener', 'xhigh'],
    ['retried', 'high']
  ]) {
    await current.journal().queuedMessages.insert({
      messageId,
      body: hostTestMessage(messageId),
      unattended: false,
      deliveryMode: 'queue',
      options: { effort },
      optionsAgent: 'codex'
    })
  }
  await eventually(async () =>
    expect(await current.journal().queuedMessages.get('opener')).toMatchObject({
      state: 'dispatched'
    })
  )
  await current.journal().queuedMessages.returnStopped(['retried'])
  expect(await current.sendNow('retried')).toMatchObject({ ok: true })

  await current.proveStart()
  await expectSentWithEffort(current, 'opener', 'xhigh')
  const finish = await openTurnFor(current, await current.handoffId('opener'))
  for (let look = 0; look < 5; look += 1) {
    await current.host.serialize(SESSION, async () => {})
  }
  expect((await current.handoff('retried'))?.handedOverAt).toBeFalsy()
  await finish()
  await expectSentWithEffort(current, 'retried', 'high')
})

/** A card queued with `carried` while a gpt-6.1-sol turn runs. */
async function queueDuringTurn(carried: Record<string, string>) {
  const running = { model: 'gpt-6.1-sol', effort: 'xhigh', interactionMode: 'default' } as const
  const current = await createQueuedMessageTestRig({
    reportsModel: running.model,
    reportsEffort: running.effort,
    reportsInteractionMode: running.interactionMode
  })
  rig = current
  const finish = await openTurnFor(current, await current.workingSend({ carried: running }))
  const queued = await current.send('queued', 'queue-if-active', {
    carried: { ...running, ...carried }
  }).result
  const messageId = queued.ok && 'queued' in queued.value ? queued.value.queued.messageId : ''
  await expectWaitingCard(current, messageId)
  return { current, finish, messageId, dispatched: current.dispatch.mock.calls.length }
}

it('steers a card with another model into the running turn, free to open its own if that ended', async () => {
  const { current, messageId, dispatched } = await queueDuringTurn({ model: 'gpt-6.3-astra' })

  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(dispatched + 1))
  const [input] = current.dispatch.mock.calls[dispatched]!
  expect(input.executionOptions).toMatchObject({ model: 'gpt-6.3-astra' })
  expect(input).not.toHaveProperty('liveTurnId')
})

it('never steers a card into a turn running on another approval mode than the chat', async () => {
  const { current, messageId, dispatched } = await queueDuringTurn({ model: 'gpt-6.3-astra' })
  current.adapter.runningPermissionMode = () => 'full-access'

  expect(await current.sendNow(messageId)).toMatchObject({ ok: false })
  await expectWaitingCard(current, messageId)
  expect(current.dispatch.mock.calls).toHaveLength(dispatched)
})

it('never steers a Plan card into a turn that acts', async () => {
  const { current, finish, messageId, dispatched } = await queueDuringTurn({
    model: 'gpt-6.3-astra',
    interactionMode: 'plan'
  })

  expect(await current.sendNow(messageId)).toMatchObject({ ok: false })
  await expectWaitingCard(current, messageId)
  expect(current.dispatch.mock.calls).toHaveLength(dispatched)

  await finish()
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(dispatched + 1))
  expect(current.dispatch.mock.calls[dispatched]![0].executionOptions).toMatchObject({
    model: 'gpt-6.3-astra',
    interactionMode: 'plan'
  })
})

async function sendWorkerMail() {
  const operationId = hostTestOperationId()
  await createStructuredMailboxPointerHost().send({
    sessionId: SESSION,
    dispatchId: null,
    operationId,
    expectedRuntimeFence: 1,
    body: {
      ...hostTestMessage('worker_done'),
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: `orca_session_id:${SESSION}`,
          dispatchId: null,
          messages: []
        }
      }
    },
    stillOwed: () => true
  })
  return operationId
}

/** A worker's result mailed to a chat saved on `saved` while its turn runs at standard speed. */
async function mailDuringTurn(saved: Record<string, string>, approval?: 'full-access') {
  const running = { model: 'gpt-6.1-sol', effort: 'xhigh', serviceTier: 'default' }
  const current = await createQueuedMessageTestRig()
  rig = current
  setStructuredAgentSessionHost(current.host)
  current.adapter.captureMessageSteeringInputs = () => ({
    kind: 'codex',
    compiler: { active: running, activeInput: running, defaults: running }
  })
  const finish = await openTurnFor(current, await current.workingSend({ carried: running }))
  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: 1,
    options: { ...running, ...saved },
    now: NOW
  })
  if (approval) {
    current.adapter.runningPermissionMode = () => approval
  }
  const operationId = await sendWorkerMail()
  return { current, finish, operationId }
}

it('steers orchestration mail into a turn on another speed than the chat', async () => {
  const { current, operationId } = await mailDuringTurn({ serviceTier: 'priority' })

  await eventually(async () =>
    expect(await current.handoff(operationId)).toMatchObject({
      options: { model: 'gpt-6.1-sol', effort: 'xhigh', serviceTier: 'default' },
      handedOverAt: expect.any(Number)
    })
  )
})

it.each<{ differs: string; saved: Record<string, string>; approval?: 'full-access' }>([
  { differs: 'Plan mode', saved: { serviceTier: 'priority', interactionMode: 'plan' } },
  {
    differs: 'approval mode',
    saved: { serviceTier: 'default' },
    approval: 'full-access'
  }
])(
  'holds orchestration mail for its own turn on the chat settings when $differs differs',
  async ({ saved, approval }) => {
    const { current, finish, operationId } = await mailDuringTurn(saved, approval)
    await current.host.queued.refresh.andDeliver(SESSION)
    await expectWaitingCard(current, operationId)

    await finish()
    await eventually(async () =>
      expect(await current.handoff(operationId)).toMatchObject({
        options: saved,
        handedOverAt: expect.any(Number)
      })
    )
  }
)

it('publishes status after delayed options-reported commits an owed turn model', async () => {
  let ranObserved = false
  const current = await createQueuedMessageTestRig({
    hostDeps: {
      bindWorkerRuntime: () => () => {
        ranObserved = true
      }
    }
  })
  rig = current
  current.dispatch.mockResolvedValueOnce({ state: 'admitted', ranOptions: {} })
  const events: AgentSessionStatusSummary[] = []
  current.host.subscribeStatus({
    id: 'listener',
    emit: (event) => {
      if (event.type === 'status' && event.session.sessionId === SESSION) {
        events.push(event.session)
      }
    }
  })
  await current.workingSend()
  await eventually(() => expect(ranObserved).toBe(true))
  await current.host.serialize(SESSION, async () => {})

  await current.host.handleAdapterEvent({
    type: 'options-reported',
    sessionId: SESSION,
    fence: 1,
    acquisitionGeneration: 'generation-1',
    reportedOptions: { model: 'gpt-6.3-astra' }
  })
  await eventually(() => expect(events.at(-1)?.model).toBe('gpt-6.3-astra'))
  expect(current.host.readStatusSummary(SESSION)?.model).toBe('gpt-6.3-astra')
})

const MANAGED_ASK_ONLY = parseCodexManagedPermissionRequirements({
  requirements: {
    allowedApprovalPolicies: ['on-request'],
    allowedSandboxModes: ['read-only', 'workspace-write'],
    allowedApprovalsReviewers: ['user']
  }
})

const MANAGED_OWN_ONLY = parseCodexManagedPermissionRequirements({
  requirements: {
    allowed_approval_policies: [{ granular: { sandbox_approval: true } }],
    allowed_sandbox_modes: ['workspace-write'],
    allowed_approvals_reviewers: ['User']
  }
})

function managedCodexSessions(
  acquiredMode: 'ask' | 'own',
  managedRequirements: typeof MANAGED_ASK_ONLY
) {
  return new Map([
    [
      SESSION,
      {
        permissions: { acquiredMode, launchSandboxIntact: true, cwd: '/work', managedRequirements }
      }
    ]
  ])
}

it('preserves steering, mailJoinsTurn, and queueBoundary when saved auto/full-access resolves to running ask or own under managed policy', async () => {
  const running = { model: 'gpt-6.1-sol', effort: 'xhigh', interactionMode: 'default' } as const
  const current = await createQueuedMessageTestRig({
    reportsModel: running.model,
    reportsEffort: running.effort,
    reportsInteractionMode: running.interactionMode
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: 1,
    permissionMode: 'auto',
    now: NOW
  })
  const askSessions = managedCodexSessions('ask', MANAGED_ASK_ONLY)
  current.adapter.runningPermissionMode = () => 'ask'
  current.adapter.permissionModeRequiresAcquisition = codexNativeResumeRequirement(askSessions)
  current.adapter.effectivePermissionMode = codexEffectivePermissionMode(askSessions)
  current.adapter.queueBoundaryState = () => 'drain'

  const finish = await openTurnFor(current, await current.workingSend({ carried: running }))
  const child = current.host.collaboratorsForTests().sessions.get(SESSION)!.child!
  const askSteering = captureCodexSteeringInputs(
    current.host.deps,
    current.store.getRecord(SESSION)!,
    child
  )
  expect(askSteering.kind === 'codex' ? askSteering.approvalModeDiffers : true).toBeUndefined()
  expect(codexRunningTurnOptions(askSteering, { model: 'gpt-6.3-astra' })).toEqual(running)

  const followUp = await current.send('boundary-follow-up', 'queue-if-active', {
    carried: running
  }).result
  const followUpId =
    followUp.ok && 'queued' in followUp.value ? followUp.value.queued.messageId : ''
  await current.host.queued.refresh.andDeliver(SESSION)
  await eventually(async () =>
    expect(await current.handoff(followUpId)).toMatchObject({ handedOverAt: expect.any(Number) })
  )
  await current.settleAccepted(await current.handoffId(followUpId), 'boundary-follow-up')

  const mailOpId = await sendWorkerMail()
  await eventually(async () =>
    expect(await current.handoff(mailOpId)).toMatchObject({ handedOverAt: expect.any(Number) })
  )

  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: 1,
    permissionMode: 'full-access',
    now: NOW + 1
  })
  const ownSessions = managedCodexSessions('own', MANAGED_OWN_ONLY)
  current.adapter.runningPermissionMode = () => 'own'
  current.adapter.effectivePermissionMode = codexEffectivePermissionMode(ownSessions)
  const ownSteering = captureCodexSteeringInputs(
    current.host.deps,
    current.store.getRecord(SESSION)!,
    child
  )
  expect(ownSteering.kind === 'codex' ? ownSteering.approvalModeDiffers : true).toBeUndefined()
  expect(codexRunningTurnOptions(ownSteering, { model: 'gpt-6.3-astra' })).toEqual(running)
  await finish()
})

it('admits a Codex steer in fresh-input admission when saved permission shifts between modes resolving to the same running policy', async () => {
  const askSessions = managedCodexSessions('ask', MANAGED_ASK_ONLY)
  const runSteer = async (afterClaim: AgentChatPermissionChoice) => {
    let savedMode: AgentChatPermissionChoice = 'auto'
    const sentModes: AgentChatPermissionChoice[] = []
    const admit = createFreshInputAdmission(
      {
        adapter: {
          runningPermissionMode: () => 'ask',
          effectivePermissionMode: codexEffectivePermissionMode(askSessions),
          permissionModeRequiresAcquisition: codexNativeResumeRequirement(askSessions)
        },
        serialize: async <T>(_id: string, task: () => Promise<T>) => task(),
        immediatePermission: () => savedMode,
        retainedWork: async () => false
      },
      SESSION,
      {
        clientMessageId: 'steer-msg',
        fence: 1,
        payloadFingerprint: 'fp',
        dispatchState: 'pending',
        providerItemId: null,
        reason: null,
        submittedAt: NOW,
        resolvedAt: null
      },
      () => ({ fence: 1, permissionMode: 'ask' }),
      async () => {},
      async () => 'not-due'
    )
    const result = await admit(
      (mode) => ({
        kind: 'write',
        canWrite: () => true,
        send: () => (sentModes.push(mode), Promise.resolve('steered'))
      }),
      undefined,
      {
        isCurrent: () => true,
        prepare: async () => hostTestMessage('steer'),
        claim: async () => {
          savedMode = afterClaim
        }
      },
      'steer'
    )
    return { result, sentModes }
  }

  await expect(runSteer('full-access')).resolves.toMatchObject({
    result: { kind: 'sent' },
    sentModes: ['full-access']
  })
  await expect(runSteer('own')).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
})
