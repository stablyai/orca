import { expect } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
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
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { automaticSwitchCutIdentity } from '../../../../providers/accounts/automatic-account-switch'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
import {
  formatHandledSwitchWalkEntry,
  onwardAdapterMethods
} from '../../../../providers/accounts/automatic-switch-onward'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { escalateChatWorkerError } from './chat-worker-error-escalation'

const HOST = { kind: 'local', hostId: 'local' } as const
export const SESSIONS = [
  testOrcaSessionId('1a2b3c4d-1111-4111-8111-111111111111'),
  testOrcaSessionId('2a2b3c4d-2222-4222-8222-222222222222'),
  testOrcaSessionId('3a2b3c4d-3333-4333-8333-333333333333')
] as const
export const BOT_FOLDER_ID = 'folder-backup-refusal-receiver'
const BOT_WORKSPACE_ID = folderWorkspaceKey(BOT_FOLDER_ID)
export type AccountId = 'a' | 'b' | 'c' | 'd'

let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
const handles: string[] = []

export async function cleanupBackupRefusalRig() {
  for (const handle of handles.splice(0)) {
    structuredWorkerIdentities.forget(handle)
  }
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  rig = db = undefined
}

export function assertRefusalWording(body: string, continues: boolean) {
  expect(body).toContain(
    'The worker reached its usage limit, and the account Orca moved it to refused it:'
  )
  if (continues) {
    expect(body).toContain('Orca continues this worker by itself once another account is ready.')
  } else {
    expect(body).toContain('Orca has not scheduled a continue for this worker.')
    expect(body).toContain('or switch to an account that works.')
  }
  expect(body).not.toContain('has room again')
  expect(body).not.toContain('out of usage')
  expect(body).not.toContain('wait until the limit resets')
}

export async function startBackupRefusalRig(
  options: {
    paired?: boolean
    workerCount?: 1 | 2 | 3
    accounts?: readonly AccountId[]
    holdOnwardSwitch?: () => Promise<void> | undefined
    botWorkspace?: boolean
    onRequestFailure?: (
      f: StructuredAgentSessionRequestFailure,
      d: OrchestrationDb
    ) => Promise<void>
  } = {}
) {
  const paired = options.paired ?? false
  const workerCount = options.workerCount ?? 1
  const accounts = options.accounts ?? (['a', 'b', 'c'] as const)
  const location = options.botWorkspace
    ? { ...HOST_TEST_LOCATION, workspaceId: BOT_WORKSPACE_ID }
    : HOST_TEST_LOCATION
  const d = (db = new OrchestrationDb(':memory:'))
  const run = d.runs.createRun({
    objective: 'review',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const deps = { getDb: () => d, notify: () => {}, isWaitingForMail: () => false }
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
      worktreeId: location.workspaceId,
      effects: [],
      setupState: 'not_applicable' as const
    }
    if (paired) {
      d.remoteAttachments.createRemoteDispatchAttachment({
        dispatchId,
        taskId: task.id,
        homePeerFingerprint: 'p',
        protocolVersion: 99,
        runtimeEpoch: 'e1',
        mutationReceipt: {
          callerFingerprint: 'p',
          requestId: `r-${index + 1}`,
          method: 'attach',
          payloadHash: `h-${index + 1}`
        }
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
    } else if (!options.botWorkspace) {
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
  let switchingOn = true
  let autoContinueOn = true
  let adapterAfter = 0
  let targetHoldFn: AutomaticSwitchAdapter['targetHold']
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
  const selected = (): AccountId => (settings.activeClaudeManagedAccountId as AccountId) ?? 'a'
  const switchCalls: { onward: boolean; ids: string[] }[] = []

  const adapter: AutomaticSwitchAdapter = {
    provider: 'claude',
    label: 'Claude',
    after: () => adapterAfter,
    idle: () => true,
    stateKey: () => `${selected()}:${handledCuts.length}`,
    hasOtherAccount: () => accounts.length > 1,
    targetHold: (accountId, group, now) => targetHoldFn?.(accountId, group, now),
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
      const idx = accounts.indexOf(current)
      const next = idx !== -1 && idx + 1 < accounts.length ? accounts[idx + 1]! : null
      if (!next) {
        return { reasons: handled.map((cut) => ({ cut, reason: 'no-other-account' as const })) }
      }
      return commitAtCut(handled[0]!, async () => {
        for (const c of handled) {
          handledCuts.push(
            formatHandledSwitchWalkEntry(
              automaticSwitchCutIdentity(c.id, c.cut),
              c.onward ? [c.onward.accountId] : []
            )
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
    attach: { location, accountHome: home('a') },
    usageLimitAutoContinue: {
      accountWitness: selected,
      launchAccountId: () => selected(),
      isEnabled: () => autoContinueOn,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => switchingOn,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([['claude', adapter]])
    },
    hostDeps: {
      onRequestFailure: (f) =>
        void reports.push(
          options.onRequestFailure
            ? options.onRequestFailure(f, d)
            : escalateChatWorkerError(f, deps)
        )
    }
  })
  const { host, store } = rig
  setStructuredAgentSessionHost(host)
  host.deps.launchAccountHome = async () => home(selected())
  for (const worker of workers.slice(1)) {
    const attach = hostTestAttachParams(null, {
      provider: 'claude',
      agent: 'claude',
      location,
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

  const publish = async (sessionId: string) => {
    host.collaboratorsForTests().clientDelivery.publishJournal(sessionId, rig!.journal(sessionId))
    await host.collaboratorsForTests().clientDelivery.drainStatusWrites()
  }
  const latestDispatchFor = (sessionId: string) =>
    rig!.dispatch.mock.calls.findLast(([c]) => c.sessionId === sessionId)?.[0]
  const dispatchCountFor = (sessionId: string) =>
    rig!.dispatch.mock.calls.filter(([c]) => c.sessionId === sessionId).length
  const settleContinue = async (workerIndex: number) => {
    const worker = workers[workerIndex]!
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
  }
  const settleReports = async () => {
    await new Promise<void>((r) => setImmediate(r))
    await Promise.all(reports)
    reports.length = 0
  }
  const moveAllToBackupB = async (openerFor?: (workerIndex: number) => string | undefined) => {
    const resetsAt = NOW + 60 * 60_000
    for (let i = 0; i < workers.length; i++) {
      const worker = workers[i]!
      const userItemId = openerFor?.(i)
      await appendUsageLimitedTurn(rig!.journal(worker.sessionId), {
        fence: store.getRecord(worker.sessionId)!.lease.runtimeFence,
        resetsAt,
        name: `limit-a-${worker.dispatchId}`,
        at: clock,
        ...(userItemId ? { userItemId } : {})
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
    for (let i = 0; i < workers.length; i++) {
      await settleContinue(i)
      expect(store.getRecord(workers[i]!.sessionId)?.launchedAccount?.accountId).toBe('b')
    }
    await settleReports()
  }

  let failSeq = 0
  const failBackupTurn = async (
    workerIndex: number,
    mode: 'noSubscription' | 'notSignedIn' | 'unrelated' | 'predictionDenied',
    customUserItemId?: string
  ) => {
    const worker = workers[workerIndex]!
    const sent = latestDispatchFor(worker.sessionId)
    const name = `turn-${++failSeq}-${workerIndex}-${mode}`
    clock += 100
    const fact =
      mode === 'notSignedIn'
        ? agentSessionFailureFact('notSignedIn')
        : mode === 'noSubscription'
          ? agentSessionFailureFact('providerResponseFailed', {
              noSubscription: true,
              detail: { text: 'No active subscription', audience: 'person' }
            })
          : mode === 'predictionDenied'
            ? agentSessionFailureFact('providerRejected', {
                predictionPermissionDenied: true,
                detail: { text: 'Prediction permission denied', audience: 'person' }
              })
            : agentSessionFailureFact('providerResponseFailed', {
                detail: { text: 'Upstream 500 error', audience: 'person' }
              })
    const userItemId =
      customUserItemId ?? (sent ? agentJournalSubmissionKey(sent.clientMessageId) : undefined)
    await appendFailedTurn(
      rig!.journal(worker.sessionId),
      {
        fence: store.getRecord(worker.sessionId)!.lease.runtimeFence,
        name,
        at: clock,
        ...(userItemId ? { userItemId } : {})
      },
      fact
    )
    await publish(worker.sessionId)
    return agentJournalItemKey({ provider: 'orca', clientMessageId: name })
  }

  const moveLeadToAccount = async (
    mode: 'noSubscription' | 'notSignedIn',
    target: AccountId,
    expectedSends: number
  ) => {
    await failBackupTurn(0, mode)
    await eventually(async () => {
      await host.usageLimitContinue.tick()
      expect(selected()).toBe(target)
      expect(dispatchCountFor(workers[0]!.sessionId)).toBe(expectedSends)
    })
    await settleReports()
  }

  const unreadMailboxMessages = () =>
    d.runDeliveries.getUnreadRunMailbox(run.id, 50, ['escalation'])
  const relayedFor = (workerIndex = 0) =>
    d.relayReports.listFederationRelay({
      dispatchId: workers[workerIndex]!.dispatchId,
      direction: 'to_home',
      afterSequence: 0
    })
  const relayedMessages = (workerIndex = 0) =>
    relayedFor(workerIndex).map((row) => {
      const outer = JSON.parse(row.payload) as { subject: string; body: string; payload: string }
      return {
        kind: row.kind,
        subject: outer.subject,
        body: outer.body,
        payload: JSON.parse(outer.payload) as Record<string, unknown>
      }
    })
  const expectOpen = (workerIndex: number) => {
    if (!paired) {
      expect(d.dispatches.getDispatchContextById(workers[workerIndex]!.dispatchId)?.status).toBe(
        'dispatched'
      )
      expect(d.tasks.getTask(workers[workerIndex]!.taskId)?.status).toBe('dispatched')
    }
  }
  const expectSingleRefusalNotice = (workerIndex: number, continues: boolean) => {
    if (!paired) {
      const msgs = unreadMailboxMessages()
      expect(msgs).toHaveLength(1)
      expect(msgs[0]!.subject).toBe('Worker hit its usage limit')
      assertRefusalWording(msgs[0]!.body, continues)
      const payload = JSON.parse(msgs[0]!.payload ?? 'null')
      expect(payload).toMatchObject({ failureKind: 'usageLimitReached' })
      expect(payload.orcaContinues).toBe(continues ? true : undefined)
    } else {
      const relayed = relayedMessages(workerIndex)
      expect(relayed).toHaveLength(1)
      expect(relayed[0]!.kind).toBe('escalation')
      expect(relayed[0]!.subject).toBe('Worker hit its usage limit')
      assertRefusalWording(relayed[0]!.body, continues)
      expect(relayed[0]!.payload).toMatchObject({ failureKind: 'usageLimitReached' })
      expect(relayed[0]!.payload.orcaContinues).toBe(continues ? true : undefined)
    }
    expectOpen(workerIndex)
  }

  return {
    d,
    rig: rig!,
    host,
    store,
    workers,
    switchCalls,
    selected,
    now: () => clock,
    advance: (ms: number) => (clock += ms),
    setSelected: (id: AccountId) => (settings.activeClaudeManagedAccountId = id),
    setSettings: (next: { switchingOn?: boolean; autoContinueOn?: boolean; after?: number }) => {
      if (next.switchingOn !== undefined) {
        switchingOn = settings.automaticAccountSwitching = next.switchingOn
      }
      if (next.autoContinueOn !== undefined) {
        autoContinueOn = next.autoContinueOn
      }
      if (next.after !== undefined) {
        adapterAfter = next.after
      }
    },
    setTargetHold: (fn: AutomaticSwitchAdapter['targetHold']) => (targetHoldFn = fn),
    settleContinue,
    settleReports,
    moveAllToBackupB,
    moveLeadToAccount,
    failBackupTurn,
    unreadMailboxMessages,
    relayedFor,
    relayedMessages,
    dispatchCountFor,
    expectOpen,
    expectSingleRefusalNotice,
    flushRead: async (workerIndex: number) => {
      await rig!.journal(workers[workerIndex]!.sessionId).reads.usageLimitSweepCut()
      await new Promise<void>((r) => setImmediate(r))
    }
  }
}
