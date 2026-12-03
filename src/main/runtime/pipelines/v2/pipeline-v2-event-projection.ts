import {
  PIPELINE_EVENT_STREAM_VERSION as schemaVersion,
  PipelineEventFact,
  type PipelineEventCursor,
  type PipelineEventSnapshot
} from '../../../../shared/pipelines/v2/pipeline-event-stream-contract'
import type { PipelineV2Event } from '../../../../shared/pipelines/v2/pipeline-v2-results'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'

export function pipelineV2EventSnapshot(run: PipelineV2Run, hostId: string): PipelineEventSnapshot {
  return {
    schemaVersion,
    type: 'snapshot',
    projectId: run.workspace.projectId,
    workspaceId: run.workspace.id,
    watermark: {
      scope: {
        hostId,
        workspaceInstanceId: run.workspace.instanceId,
        runId: run.id,
        streamGeneration: 1
      },
      sequence: run.eventSequence
    },
    run: {
      state: run.state,
      revision: run.revision,
      stageId: run.stageId,
      visitId: run.currentVisitId,
      ...invocationAtRevision(run, run.currentVisitId, run.revision)
    }
  }
}

export function projectPipelineV2Event(
  event: PipelineV2Event,
  run: PipelineV2Run,
  scope: PipelineEventCursor['scope']
): PipelineEventFact {
  const state = event.state
  const fields = {
    schemaVersion,
    cursor: { scope, sequence: event.sequence },
    change: event.kind,
    run: {
      state,
      revision: event.revision,
      stageId: event.stageId,
      visitId: event.visitId,
      ...invocationAtRevision(run, event.visitId, event.revision)
    }
  }
  return PipelineEventFact.parse(
    state === 'completed' || state === 'failed'
      ? { ...fields, type: 'terminal' }
      : {
          ...fields,
          type: 'event',
          category:
            state === 'waiting_owner' ||
            state === 'waiting_setup' ||
            state === 'reconciliation_required' ||
            event.kind === 'interrupted' ||
            event.kind === 'launch_refused'
              ? 'blocked'
              : 'progress'
        }
  )
}

function invocationAtRevision(run: PipelineV2Run, visitId: string, revision: number) {
  // The reservation records the input revision, one before the first event naming the invocation.
  const invocation = run.invocations.findLast(
    (value) => value.visitId === visitId && value.inputRevision < revision
  )
  return invocation && { invocationId: invocation.id }
}
