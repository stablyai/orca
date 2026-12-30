import { access } from 'node:fs/promises'
import type { PipelineGateRequest } from '#shared/pipelines/pipeline-gate-request'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import { isPipelineCoordinated } from './pipeline-mailbox-owner'
import { pipelineStoreFile } from './store/pipeline-store-client'

/** Mail to a pipeline's Run wakes its driver instead of a coordinator; returns whether it did. */
export function wakePipelineRunMail(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb | null,
  handle: string
): boolean {
  if (!db || !handle.startsWith('run:')) {
    return false
  }
  const runId = handle.slice(4)
  if (!isPipelineCoordinated(db.runs.getRunRaw(runId))) {
    return false
  }
  void import('./pipeline-driver')
    .then(({ pipelineDriver }) => pipelineDriver(runtime, db).wake(runId))
    .catch((error) => console.warn('[pipelines] Mail wake failed', error))
  return true
}

export function requestPipelineTrust(
  runtime: OrcaRuntimeService,
  event: Extract<RuntimeClientEvent, { type: 'pipelineTrustRequested' }>
): void {
  runtime.parts.window.notifier?.pipelineTrustRequested(event)
  runtime.parts.events.emitClientEvent(event)
}

export function requestPipelineGate(runtime: OrcaRuntimeService, event: PipelineGateRequest): void {
  runtime.parts.window.notifier?.pipelineGateRequested(event)
  runtime.parts.events.emitClientEvent(event)
}

/** After startup, resumes the profile's unfinished pipelines; a profile that never ran one starts nothing. */
export function startPipelineRecovery(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  isCurrent: () => boolean
): void {
  if (db.dbPath === ':memory:') {
    return
  }
  void access(pipelineStoreFile(db))
    .then(async () => {
      const { pipelineDriver } = await import('./pipeline-driver')
      if (isCurrent()) {
        await pipelineDriver(runtime, db).restore()
      }
    })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        console.warn('[pipelines] Restart recovery failed', error)
      }
    })
}
