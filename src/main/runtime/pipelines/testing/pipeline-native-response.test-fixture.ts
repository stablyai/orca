import type { AgentJournalSnapshot } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
import { pinPipelineDispatchRequest } from '../../orchestration/db/runs/pipeline-run-authority'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { PipelineV2Ports, PipelineV2LaunchRequest } from '../v2/pipeline-v2-execution'

export const scriptedWorkflowSessionId = createOrcaSessionId(
  () => 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
)
export const scriptedWorkflowRequestId = 'fixture-model-request'

export function readScriptedWorkflowSnapshot(
  prompt: string,
  text: readonly string[],
  sessionId = scriptedWorkflowSessionId
): AgentJournalSnapshot {
  return {
    sessionId,
    cursor: { epoch: 'epoch-1', sequence: 3 },
    submissions: [
      {
        clientMessageId: scriptedWorkflowRequestId,
        fence: 1,
        payloadFingerprint: 'fixture-send',
        dispatchState: 'accepted',
        acceptedSequence: 1,
        providerItemId: 'provider-input',
        reason: null,
        submittedAt: 1,
        resolvedAt: 2
      }
    ],
    items: [
      {
        itemId: agentJournalSubmissionKey(scriptedWorkflowRequestId),
        sequence: 1,
        revision: 1,
        observedAt: 1,
        turnScope: { kind: 'turn', turnItemId: 'root-turn' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: prompt }] }
      },
      {
        itemId: 'root-turn',
        sequence: 2,
        revision: 1,
        observedAt: 4,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'turn',
          turnId: 'provider-turn',
          userItemId: 'provider-input',
          state: 'completed',
          outcome: 'success',
          startedAt: 2,
          completedAt: 4
        }
      },
      {
        itemId: 'root-output',
        sequence: 3,
        revision: 1,
        observedAt: 3,
        turnScope: { kind: 'turn', turnItemId: 'root-turn' },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: text.map((part) => ({ type: 'text', text: part }))
        }
      }
    ]
  }
}

export async function startScriptedWorkflowDispatch(
  db: OrchestrationDb,
  workspaceId: string,
  request: PipelineV2LaunchRequest,
  spec: string,
  prepared: Parameters<PipelineV2Ports['startInvocation']>[2],
  sessionId = scriptedWorkflowSessionId
): ReturnType<PipelineV2Ports['startInvocation']> {
  const native = db.createRun({
    objective: 'Fixture',
    owner: { kind: 'pipeline', pipelineRunId: request.runId },
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const { dispatch } = db.createStartingWorkerDispatch({
    taskSpec: spec,
    taskRunId: native.id,
    startOptions: {},
    creator: { kind: 'system' },
    maxDepth: 2,
    pipelineAuthority: {
      pipelineRunId: request.runId,
      invocationId: request.invocation.id,
      completionMode: 'response'
    }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: formatOrcaSessionAddress(sessionId),
    paneKey: null,
    processIncarnation: null,
    worktreeId: workspaceId,
    effects: [],
    setupState: 'not_applicable'
  })
  db.markWorkerDispatchReady(dispatch.id)
  pinPipelineDispatchRequest(db, dispatch.id, scriptedWorkflowRequestId, sessionId)
  const session = {
    kind: 'structured' as const,
    sessionId,
    compatibilityKey: request.executor.compatibilityKey
  }
  await prepared({ dispatchId: dispatch.id, session })
  return {
    state: 'ready',
    dispatchId: dispatch.id,
    session,
    responseMessageId: scriptedWorkflowRequestId
  }
}
