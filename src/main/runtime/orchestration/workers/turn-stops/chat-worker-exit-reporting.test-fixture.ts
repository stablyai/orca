import { expect } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createOrchestrationRpcHarness } from '../../../rpc/methods/orchestration/rpc-test-harness'
import { projectWorkerFleet } from '../../../rpc/methods/orchestration/worker/fleet/worker-list-projection'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { createSessionWorkerLivenessReader } from '../lifecycle/session-worker-liveness'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import {
  reportChatWorkerClosedByUser,
  reportChatWorkerProviderDeath
} from './chat-worker-provider-death'
import { createUsageLimitStallTestControl } from './chat-worker-usage-limit-stalls.test-fixture'

export const CHAT_WORKER_EXIT_SESSION = testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
export const CHAT_WORKER_EXIT_HANDLE = mintStructuredWorkerHandle()
export const CHAT_WORKER_EXIT_RUNTIME = 'runtime-under-test'

export function createChatWorkerExitHarness() {
  const SESSION = CHAT_WORKER_EXIT_SESSION
  const HANDLE = CHAT_WORKER_EXIT_HANDLE
  const RUNTIME = CHAT_WORKER_EXIT_RUNTIME
  const harness = createOrchestrationRpcHarness()
  let db: OrchestrationDb | undefined
  let rig: QueuedMessageTestRig | undefined
  let lane: AcpStructuredLane | undefined

  const cleanup = async () => {
    lane?.dispose()
    structuredWorkerIdentities.forget(HANDLE)
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    if (db) {
      harness.cleanup()
    }
    lane = undefined
    rig = undefined
    db = undefined
  }

  const startWorker = async ({
    unavailableErrorRead = false,
    autoContinue = { enabled: false }
  } = {}) => {
    const { db: database, runtime, ctx } = harness.setup(false)
    db = database
    const run = database.createRun({
      objective: 'collect a report',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const task = database.createTask({ spec: 'inspect a file', runId: run.id })
    const { dispatch } = database.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: {}
    })
    database.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: HANDLE,
      paneKey: mintStructuredWorkerPaneKey(SESSION),
      processIncarnation: structuredWorkerProcessIncarnation(SESSION),
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: HOST_TEST_LOCATION.workspaceId,
      terminalOwnership: 'created',
      effects: [],
      setupState: 'not_applicable'
    })
    database.markWorkerDispatchReady(dispatch.id)

    const stallControl = createUsageLimitStallTestControl(database, dispatch.id, NOW)
    const { deps } = stallControl
    const mailWorker = (body: string) =>
      database.insertMessage({
        from: 'term_coordinator',
        to: `dispatch:${dispatch.id}`,
        subject: 'More work',
        body,
        type: 'status',
        runId: run.id
      })
    const reports: Promise<void>[] = []
    const current = await createQueuedMessageTestRig({
      sessionId: SESSION,
      restartable: true,
      hostDeps: {
        usageLimitAutoContinue: {
          isEnabled: () => autoContinue.enabled,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {}
        },
        onRequestFailure: (failure) => {
          const request = unavailableErrorRead
            ? { ...failure, read: () => Promise.reject(new Error('journal read unavailable')) }
            : failure
          reports.push(escalateChatWorkerError(request, deps))
        },
        onIdleProviderDeath: (death) => reportChatWorkerProviderDeath(death, deps),
        onUserClosedProvider: (closed) => reportChatWorkerClosedByUser(closed, RUNTIME, deps)
      }
    })
    rig = current
    setStructuredAgentSessionHost(current.host)
    await current.store.setSessionTabVisibility(SESSION, true)
    const { sessions, lifetime } = current.host.collaboratorsForTests()
    await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    const journal = sessions.get(SESSION)?.journal
    const child = sessions.get(SESSION)?.child
    const sink = providerTimelineSink(current.providerEvents())
    if (!journal || !child?.generation || !sink) {
      throw new Error('expected the attached provider')
    }

    const timeline = new AcpStructuredLane({
      sink,
      sessionId: SESSION,
      agent: 'codex',
      agentName: 'Worker',
      generation: child.generation,
      providerSessionId: 'fixture-thread',
      dialect: OPENCODE_ACP_DIALECT,
      logger: recordingStructuredAgentSessionLogger().logger,
      onInputAccepted: () => {},
      onFailed: (reason) => {
        throw new Error(reason)
      }
    })
    lane = timeline
    timeline.apply([{ type: 'turn.open', turn: 'work', at: NOW - 100 }])
    await sink.written?.()

    const exit = {
      type: 'ended',
      sessionId: SESSION,
      cause: 'unexpected-exit',
      reason: 'provider process exited',
      failure: agentSessionFailureFact('providerExited', {
        detail: { text: 'fixture process exit code 42', audience: 'log' }
      }),
      fence: child.fence,
      acquisitionGeneration: child.generation,
      observedAt: NOW
    } as const
    const reportExit = () => current.host.handleAdapterEvent(exit)
    const endTimeline = () =>
      timeline.apply([
        { type: 'session.ended', verdict: { state: 'interrupted', completedAt: NOW } }
      ])
    const finishAtUsageLimit = async (
      turn = 'work',
      usageLimit: { resetsAt?: number } = { resetsAt: NOW + 60_000 }
    ) => {
      timeline.apply([
        ...(turn === 'work' ? [] : [{ type: 'turn.open' as const, turn, at: NOW }]),
        {
          type: 'item.open',
          item: `usage-limit-${turn}`,
          join: { turn },
          body: {
            kind: 'status',
            ...agentSessionFailureWords(
              agentSessionFailureFact('usageLimitReached', { usageLimit }),
              { surface: 'row' }
            )
          }
        },
        {
          type: 'turn.end',
          turn,
          state: 'completed',
          outcome: 'failure',
          at: turn === 'work' ? NOW - 1 : NOW + 1
        }
      ])
      await sink.written?.()
    }
    const writePartialReply = () => {
      timeline.apply([
        {
          type: 'text.delta',
          item: { id: 'reply' },
          channel: 'assistant',
          text: 'Work in progress'
        }
      ])
      timeline.flush()
    }
    const record = () => current.store.requireWritableRecord(SESSION)
    const project = () =>
      projectWorkerFleet({
        rows: database.listWorkerTerminalResources({ dispatchIds: [dispatch.id], limit: 1 }),
        attentionFacts: database.getWorkerAttentionFactsForDispatches([dispatch.id], NOW),
        statuses: [],
        observeSession: createSessionWorkerLivenessReader(database, [], undefined, {
          includeResumeGuidance: true
        }),
        limit: 1,
        now: NOW
      }).workers[0]
    const readReports = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      await Promise.all(reports)
      return database
        .getUnreadRunMailbox(run.id, 20, ['escalation'])
        .map(({ payload }) => JSON.parse(payload ?? 'null'))
    }
    const resume = async () => {
      const followUp = current.send('Continue the same task', undefined, {
        fence: record().lease.runtimeFence,
        internal: true
      })
      expect(await followUp.result).toMatchObject({ ok: true })
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      const resumed = sessions.get(SESSION)?.child
      if (!resumed?.generation) {
        throw new Error('expected the resumed provider')
      }
      expect(resumed.fence).not.toBe(child.fence)
      return { fence: resumed.fence, acquisitionGeneration: resumed.generation }
    }
    return {
      ...stallControl,
      runtime,
      ctx,
      current,
      database,
      task,
      dispatch,
      journal,
      sink,
      record,
      project,
      endTimeline,
      finishAtUsageLimit,
      writePartialReply,
      readReports,
      reportExit,
      resume,
      lifetime,
      exit,
      mailWorker
    }
  }

  return { harness, startWorker, cleanup }
}

export type StartedChatWorker = Awaited<
  ReturnType<ReturnType<typeof createChatWorkerExitHarness>['startWorker']>
>
