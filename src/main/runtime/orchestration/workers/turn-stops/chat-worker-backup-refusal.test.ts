import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { deferred } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  appendFailedTurn,
  appendUsageLimitedTurn
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { automaticSwitchCutIdentity } from '../../../../providers/accounts/automatic-account-switch'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
import {
  formatHandledSwitchWalkEntry,
  onwardAdapterMethods
} from '../../../../providers/accounts/automatic-switch-onward'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  parseFederatedLifecycle,
  parseRelayedMessage
} from '../../legacy-remote-home/federation-sync-message'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { escalateChatWorkerError } from './chat-worker-error-escalation'

const HOST = { kind: 'local', hostId: 'local' } as const
const SESSIONS = [
  testOrcaSessionId('1a2b3c4d-1111-4111-8111-111111111111'),
  testOrcaSessionId('2a2b3c4d-2222-4222-8222-222222222222'),
  testOrcaSessionId('3a2b3c4d-3333-4333-8333-333333333333')
] as const

let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
const handles: string[] = []

afterEach(async () => {
  for (const handle of handles.splice(0)) {
    structuredWorkerIdentities.forget(handle)
  }
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  rig = db = undefined
})

async function startBackupRefusalRig(
  options: {
    paired?: boolean
    workerCount?: 1 | 2 | 3
    accounts?: readonly ('a' | 'b' | 'c')[]
    holdOnwardSwitch?: () => Promise<void> | undefined
  } = {}
) {
  const paired = options.paired ?? false
  const workerCount = options.workerCount ?? 1
  const accounts = options.accounts ?? (['a', 'b', 'c'] as const)
  const d = (db = new OrchestrationDb(':memory:'))
  const run = d.runs.createRun({
    objective: 'review',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const deps = {
    getDb: () => d,
    notify: () => {},
    isWaitingForMail: () => false
  }
  const workers = SESSIONS.slice(0, workerCount).map((sessionId, index) => {
    const handle = mintStructuredWorkerHandle()
    handles.push(handle)
    const paneKey = mintStructuredWorkerPaneKey(sessionId)
    const inc = structuredWorkerProcessIncarnation(sessionId)
    const task = d.tasks.createTask({ spec: `work-${index + 1}`, runId: run.id })
    const dispatchId = paired
      ? `dsp_remote_${index + 1}`
      : d.workerStarts.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 10,
          taskId: task.id,
          startOptions: {}
        }).dispatch.id
    const auth = {
      dispatchId,
      paneKey,
      processIncarnation: inc,
      worktreeId: HOST_TEST_LOCATION.workspaceId,
      effects: [],
      setupState: 'not_applicable' as const
    }
    if (paired) {
      const receipt = {
        callerFingerprint: 'p',
        requestId: `r-${index + 1}`,
        method: 'attach',
        payloadHash: `h-${index + 1}`
      }
      d.remoteAttachments.createRemoteDispatchAttachment({
        dispatchId,
        taskId: task.id,
        homePeerFingerprint: 'p',
        protocolVersion: 99,
        runtimeEpoch: 'e1',
        mutationReceipt: receipt
      })
      d.remoteAuthority.prepareRemoteAttachmentAuthority({ ...auth, terminalHandle: handle })
      d.remoteAttachments.recordRemoteAttachmentStage({
        dispatchId,
        stage: 'ready',
        state: 'ready'
      })
      structuredWorkerIdentities.register({
        handle,
        sessionId,
        agent: 'claude',
        paneKey,
        processIncarnation: inc,
        worktreeId: auth.worktreeId,
        hostScope: HOST
      })
    } else {
      d.workerAuthority.prepareStartingWorkerAuthority({
        ...auth,
        handle,
        hostScope: JSON.stringify(HOST),
        terminalOwnership: 'created'
      })
      d.workerDispatches.markWorkerDispatchReady(dispatchId)
    }
    return { sessionId, handle, paneKey, taskId: task.id, dispatchId }
  })

  let clock = NOW + 1_000
  const settings = getDefaultSettings('/homes')
  settings.automaticAccountSwitching = true
  settings.activeClaudeManagedAccountId = 'a'
  settings.claudeManagedAccounts = accounts.map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth' as const,
    managedAuthPath: `/homes/${id}`,
    createdAt: NOW - 10_000,
    lastAuthenticatedAt: NOW - 10_000,
    updatedAt: NOW - 10_000
  }))
  const handledCuts: string[] = []
  settings.automaticAccountSwitchHandledCuts = { claude: handledCuts }
  const home = (id: string) => ({ variable: 'CLAUDE_CONFIG_DIR', path: `/homes/${id}` })
  const selected = () => settings.activeClaudeManagedAccountId ?? 'a'
  const switchCalls: { onward: boolean; ids: string[] }[] = []

  const adapter: AutomaticSwitchAdapter = {
    provider: 'claude',
    label: 'Claude',
    after: () => 0,
    idle: () => true,
    stateKey: () => `${selected()}:${handledCuts.length}`,
    hasOtherAccount: () => accounts.length > 1,
    ...onwardAdapterMethods('claude', () => settings),
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      const current = selected()
      const matching = cuts.filter((c) =>
        c.onward ? c.onward.accountId === current : c.launchedAccountId === current
      )
      if (!matching.length) {
        return undefined
      }
      const onward = matching.some((c) => c.onward !== undefined)
      switchCalls.push({ onward, ids: matching.map((c) => c.id) })
      if (onward) {
        await options.holdOnwardSwitch?.()
      }
      const handled = matching.filter(isCurrent)
      if (!handled.length) {
        return undefined
      }
      const next = current === 'a' ? 'b' : current === 'b' && accounts.includes('c') ? 'c' : null
      if (!next) {
        return { reasons: handled.map((cut) => ({ cut, reason: 'no-other-account' as const })) }
      }
      return commitAtCut(handled[0]!, async () => {
        for (const c of handled) {
          const cutId = automaticSwitchCutIdentity(c.id, c.cut)
          handledCuts.push(
            formatHandledSwitchWalkEntry(cutId, c.onward ? [c.onward.accountId] : [])
          )
        }
        settings.activeClaudeManagedAccountId = next
        return { ...handled[0]!, handled, movedTo: next }
      })
    }
  }

  const reports: Promise<void>[] = []
  rig = await createQueuedMessageTestRig({
    sessionId: workers[0]!.sessionId,
    agent: 'claude',
    restartable: true,
    now: () => clock,
    accountKey: selected,
    acquiredAccountHome: () => home(selected()),
    attach: { accountHome: home('a') },
    usageLimitAutoContinue: {
      accountWitness: selected,
      launchAccountId: () => selected(),
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([['claude', adapter]])
    },
    hostDeps: {
      onRequestFailure: (f) => void reports.push(escalateChatWorkerError(f, deps))
    }
  })
  const { host, store } = rig
  setStructuredAgentSessionHost(host)
  host.deps.launchAccountHome = async () => home(selected())

  for (const worker of workers.slice(1)) {
    const attach = hostTestAttachParams(null, {
      provider: 'claude',
      agent: 'claude',
      providerHandle: { kind: 'claude', sessionId: `thread-${worker.sessionId}`, leafUuid: null },
      accountHome: home('a'),
      envelope: {
        sessionId: worker.sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      }
    })
    expect(await host.attach(QUEUED_RIG_CALLER, attach)).toMatchObject({ ok: true })
  }
  const { sessions } = host.collaboratorsForTests()
  for (const worker of workers) {
    await eventually(() => expect(sessions.get(worker.sessionId)?.child?.phase).toBe('ready'))
    await host.tabs.setSessionTabVisibility(worker.sessionId, true)
  }

  const completions: { sessionId: string; turnId: string; outcome: string }[] = []
  host.subscribeTurnCompletions({
    id: 'backup-refusal-completions',
    includePrompts: true,
    emit: (event) => {
      if (event.type === 'completion') {
        completions.push({
          sessionId: event.completion.sessionId,
          turnId: event.completion.turnId,
          outcome: event.completion.outcome
        })
      }
    }
  })

  const publish = async (sessionId: string) => {
    host.collaboratorsForTests().clientDelivery.publishJournal(sessionId, rig!.journal(sessionId))
    await host.collaboratorsForTests().clientDelivery.drainStatusWrites()
  }

  const latestDispatchFor = (sessionId: string) =>
    rig!.dispatch.mock.calls.findLast(([c]) => c.sessionId === sessionId)?.[0]

  const moveAllToBackupB = async () => {
    const resetsAt = NOW + 60 * 60_000
    for (const worker of workers) {
      const fence = store.getRecord(worker.sessionId)!.lease.runtimeFence
      await appendUsageLimitedTurn(rig!.journal(worker.sessionId), {
        fence,
        resetsAt,
        name: `limit-a-${worker.dispatchId}`,
        at: clock
      })
      await publish(worker.sessionId)
    }
    await eventually(async () => {
      await host.usageLimitContinue.tick()
      for (const worker of workers) {
        expect(latestDispatchFor(worker.sessionId)).toBeDefined()
      }
    })
    expect(selected()).toBe('b')
    for (const worker of workers) {
      const sent = latestDispatchFor(worker.sessionId)!
      await host.mutations.settleLateDispatch({
        sessionId: worker.sessionId,
        clientMessageId: sent.clientMessageId,
        providerIdentity: {
          provider: 'claude',
          sessionId: `thread-${worker.sessionId}`,
          uuid: `user-${sent.clientMessageId}`
        }
      })
      expect(store.getRecord(worker.sessionId)?.launchedAccount?.accountId).toBe('b')
    }
    await Promise.all(reports)
    reports.length = 0
    completions.length = 0
  }

  const failBackupTurn = async (
    workerIndex: number,
    mode: 'noSubscription' | 'notSignedIn' | 'unrelated'
  ) => {
    const worker = workers[workerIndex]!
    const sent = latestDispatchFor(worker.sessionId)
    const fence = store.getRecord(worker.sessionId)!.lease.runtimeFence
    const name = `turn-b-${workerIndex}-${mode}`
    clock += 100
    const fact =
      mode === 'notSignedIn'
        ? agentSessionFailureFact('notSignedIn')
        : mode === 'noSubscription'
          ? agentSessionFailureFact('providerResponseFailed', {
              noSubscription: true,
              detail: { text: 'No active subscription', audience: 'person' }
            })
          : agentSessionFailureFact('providerResponseFailed', {
              detail: { text: 'Upstream 500 error', audience: 'person' }
            })
    await appendFailedTurn(
      rig!.journal(worker.sessionId),
      {
        fence,
        name,
        at: clock,
        ...(sent ? { userItemId: agentJournalSubmissionKey(sent.clientMessageId) } : {})
      },
      fact
    )
    await publish(worker.sessionId)
    return agentJournalItemKey({ provider: 'orca', clientMessageId: name })
  }

  const unreadMailbox = () =>
    d.runDeliveries
      .getUnreadRunMailbox(run.id, 50, ['escalation'])
      .map((m) => JSON.parse(m.payload ?? 'null'))

  const relayedFor = (workerIndex = 0) =>
    d.relayReports.listFederationRelay({
      dispatchId: workers[workerIndex]!.dispatchId,
      direction: 'to_home',
      afterSequence: 0
    })

  const settleReports = async () => {
    await new Promise<void>((r) => setImmediate(r))
    await Promise.all(reports)
  }

  const flushRead = async (workerIndex: number) => {
    await rig!.journal(workers[workerIndex]!.sessionId).reads.usageLimitSweepCut()
    await new Promise<void>((r) => setImmediate(r))
  }

  const dispatchCountFor = (sessionId: string) =>
    rig!.dispatch.mock.calls.filter(([c]) => c.sessionId === sessionId).length

  return {
    d,
    host,
    store,
    workers,
    reports,
    switchCalls,
    completions,
    selected,
    moveAllToBackupB,
    failBackupTurn,
    unreadMailbox,
    relayedFor,
    settleReports,
    flushRead,
    dispatchCountFor
  }
}

describe('backup account refusal during automatic switch', () => {
  it.each([
    ['local', 'noSubscription', false],
    ['relay', 'noSubscription', true],
    ['local', 'notSignedIn', false]
  ] as const)(
    'holds first, second and third %s workers refused (%s) with real journal, verdict and mailbox until all move to C',
    async (_, mode, paired) => {
      const ctx = await startBackupRefusalRig({ paired, workerCount: 3 })
      await ctx.moveAllToBackupB()

      await ctx.failBackupTurn(0, mode)
      await eventually(async () => {
        await ctx.host.usageLimitContinue.tick()
        expect(ctx.selected()).toBe('c')
        expect(ctx.dispatchCountFor(ctx.workers[0]!.sessionId)).toBe(2)
      })
      expect(ctx.unreadMailbox()).toEqual([])
      expect(ctx.relayedFor(0)).toEqual([])

      await ctx.failBackupTurn(1, mode)
      await ctx.failBackupTurn(2, mode)
      await eventually(async () => {
        await ctx.host.usageLimitContinue.tick()
        expect(ctx.dispatchCountFor(ctx.workers[1]!.sessionId)).toBe(2)
        expect(ctx.dispatchCountFor(ctx.workers[2]!.sessionId)).toBe(2)
      })
      await ctx.settleReports()

      expect(ctx.selected()).toBe('c')
      expect(ctx.unreadMailbox()).toEqual([])
      for (let i = 0; i < 3; i++) {
        expect(ctx.relayedFor(i)).toEqual([])
        expect(ctx.store.getRecord(ctx.workers[i]!.sessionId)?.launchedAccount?.accountId).toBe('c')
        if (!paired) {
          expect(ctx.d.dispatches.getDispatchContextById(ctx.workers[i]!.dispatchId)?.status).toBe(
            'dispatched'
          )
          expect(ctx.d.tasks.getTask(ctx.workers[i]!.taskId)?.status).toBe('dispatched')
        }
      }
      expect(ctx.completions).toEqual([])
    },
    15_000
  )

  it.each([
    ['local first worker', false, 1],
    ['relay first worker', true, 1],
    ['local followed worker', false, 2],
    ['relay followed worker', true, 2]
  ] as const)(
    'reports nothing after selection while send is unaccepted, then exactly one failure if send rejects (%s)',
    async (_, paired, workerCount) => {
      const ctx = await startBackupRefusalRig({ paired, workerCount })
      await ctx.moveAllToBackupB()

      const targetIndex = workerCount - 1
      if (workerCount === 2) {
        await ctx.failBackupTurn(0, 'noSubscription')
        await eventually(async () => {
          await ctx.host.usageLimitContinue.tick()
          expect(ctx.selected()).toBe('c')
          expect(ctx.dispatchCountFor(ctx.workers[0]!.sessionId)).toBe(2)
        })
      }

      const targetSession = ctx.workers[targetIndex]!.sessionId
      const sendReached = deferred<void>()
      const releaseSend = Promise.withResolvers<never>()
      const realSend = ctx.host.send.bind(ctx.host)
      const sendSpy = vi.spyOn(ctx.host, 'send').mockImplementation((caller, params) => {
        if (params.envelope.sessionId === targetSession) {
          sendReached.resolve(undefined)
          return releaseSend.promise
        }
        return realSend(caller, params)
      })

      let pendingTick: Promise<void> | undefined
      try {
        await ctx.failBackupTurn(targetIndex, 'noSubscription')
        await ctx.flushRead(targetIndex)
        expect(ctx.unreadMailbox()).toEqual([])
        expect(ctx.relayedFor(targetIndex)).toEqual([])

        pendingTick = ctx.host.usageLimitContinue.tick()
        await sendReached.promise
        expect(ctx.selected()).toBe('c')
        await ctx.flushRead(targetIndex)

        expect(ctx.unreadMailbox()).toEqual([])
        expect(ctx.relayedFor(targetIndex)).toEqual([])
        if (!paired) {
          expect(
            ctx.d.dispatches.getDispatchContextById(ctx.workers[targetIndex]!.dispatchId)?.status
          ).toBe('dispatched')
        }

        releaseSend.reject(new Error('send rejected'))
        await pendingTick
        await ctx.settleReports()
      } finally {
        releaseSend.promise.catch(() => {})
        sendSpy.mockRestore()
      }

      if (!paired) {
        expect(ctx.unreadMailbox()).toHaveLength(1)
        expect(ctx.unreadMailbox()[0]).toMatchObject({
          failureKind: 'providerResponseFailed',
          outcome: 'failed'
        })
        expect(
          ctx.d.dispatches.getDispatchContextById(ctx.workers[targetIndex]!.dispatchId)?.status
        ).toBe('failed')
        expect(ctx.d.tasks.getTask(ctx.workers[targetIndex]!.taskId)?.status).toBe('failed')
      } else {
        const relayed = ctx.relayedFor(targetIndex)
        expect(relayed).toHaveLength(1)
        const report = parseFederatedLifecycle(
          parseRelayedMessage(relayed[0]!.payload),
          relayed[0]!.message_id,
          ctx.workers[targetIndex]!.dispatchId,
          ctx.workers[targetIndex]!.taskId
        )
        expect(report).toMatchObject({ kind: 'worker_report', outcome: 'failed' })
      }
    },
    15_000
  )

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    'holds while searching and reports exactly one failure when no backup account is left (%s)',
    async (_, paired) => {
      const switchEntered = deferred<void>()
      const releaseSwitch = deferred<void>()
      const ctx = await startBackupRefusalRig({
        paired,
        workerCount: 1,
        accounts: ['a', 'b'],
        holdOnwardSwitch: () => {
          switchEntered.resolve(undefined)
          return releaseSwitch.promise
        }
      })
      await ctx.moveAllToBackupB()

      await ctx.failBackupTurn(0, 'noSubscription')
      const tick = ctx.host.usageLimitContinue.tick()
      await switchEntered.promise
      await ctx.flushRead(0)

      expect(ctx.unreadMailbox()).toEqual([])
      expect(ctx.relayedFor(0)).toEqual([])

      releaseSwitch.resolve(undefined)
      await tick
      await ctx.settleReports()

      expect(ctx.selected()).toBe('b')
      if (!paired) {
        expect(ctx.unreadMailbox()).toHaveLength(1)
        expect(ctx.unreadMailbox()[0]).toMatchObject({
          failureKind: 'providerResponseFailed',
          outcome: 'failed'
        })
        expect(ctx.d.dispatches.getDispatchContextById(ctx.workers[0]!.dispatchId)?.status).toBe(
          'failed'
        )
      } else {
        const relayed = ctx.relayedFor(0)
        expect(relayed).toHaveLength(1)
        const report = parseFederatedLifecycle(
          parseRelayedMessage(relayed[0]!.payload),
          relayed[0]!.message_id,
          ctx.workers[0]!.dispatchId,
          ctx.workers[0]!.taskId
        )
        expect(report).toMatchObject({ kind: 'worker_report', outcome: 'failed' })
      }
    },
    15_000
  )

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    'reports an unrelated providerResponseFailed immediately without waiting for a switch (%s)',
    async (_, paired) => {
      const ctx = await startBackupRefusalRig({ paired, workerCount: 1 })
      await ctx.moveAllToBackupB()
      const switchesBefore = ctx.switchCalls.length

      await ctx.failBackupTurn(0, 'unrelated')
      await ctx.settleReports()

      expect(ctx.switchCalls.length).toBe(switchesBefore)
      if (!paired) {
        expect(ctx.unreadMailbox()).toHaveLength(1)
        expect(ctx.unreadMailbox()[0]).toMatchObject({
          failureKind: 'providerResponseFailed',
          outcome: 'failed'
        })
        expect(ctx.d.dispatches.getDispatchContextById(ctx.workers[0]!.dispatchId)?.status).toBe(
          'failed'
        )
      } else {
        const relayed = ctx.relayedFor(0)
        expect(relayed).toHaveLength(1)
        const report = parseFederatedLifecycle(
          parseRelayedMessage(relayed[0]!.payload),
          relayed[0]!.message_id,
          ctx.workers[0]!.dispatchId,
          ctx.workers[0]!.taskId
        )
        expect(report).toMatchObject({ kind: 'worker_report', outcome: 'failed' })
      }
    },
    15_000
  )
})
