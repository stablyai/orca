import { projectWorkerFleet } from '../../../rpc/methods/orchestration/worker/fleet/worker-list-projection'
import { createSessionWorkerLivenessReader } from '../lifecycle/session-worker-liveness'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { HOST_TEST_LOCATION } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

export function createChatWorkerExitReportingDispatch(
  database: OrchestrationDb,
  taskId: string,
  sessionId: string,
  handle: string,
  runtimeId: string,
  paired: boolean
): { id: string } {
  const dispatch = paired
    ? { id: 'dsp_remote' }
    : database.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId,
        startOptions: {}
      }).dispatch
  const authority = {
    dispatchId: dispatch.id,
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    worktreeId: HOST_TEST_LOCATION.workspaceId,
    effects: [],
    setupState: 'not_applicable' as const
  }
  if (paired) {
    database.createRemoteDispatchAttachment({
      dispatchId: dispatch.id,
      taskId,
      homePeerFingerprint: 'peer-home',
      protocolVersion: 99,
      runtimeEpoch: runtimeId,
      mutationReceipt: {
        callerFingerprint: 'peer-home',
        requestId: 'req-1',
        method: 'attach',
        payloadHash: 'hash'
      }
    })
    database.prepareRemoteAttachmentAuthority({ ...authority, terminalHandle: handle })
    database.recordRemoteAttachmentStage({
      dispatchId: dispatch.id,
      stage: 'ready',
      state: 'ready'
    })
    structuredWorkerIdentities.register({
      handle: handle,
      sessionId: sessionId,
      agent: 'codex',
      paneKey: authority.paneKey,
      processIncarnation: authority.processIncarnation,
      worktreeId: authority.worktreeId,
      hostScope: { kind: 'local', hostId: 'local' }
    })
  } else {
    database.prepareStartingWorkerAuthority({
      ...authority,
      handle: handle,
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'created'
    })
    database.markWorkerDispatchReady(dispatch.id)
  }

  return dispatch
}

export function projectChatWorker(database: OrchestrationDb, dispatchId: string, now: number) {
  return projectWorkerFleet({
    rows: database.listWorkerTerminalResources({ dispatchIds: [dispatchId], limit: 1 }),
    attentionFacts: database.getWorkerAttentionFactsForDispatches([dispatchId], now),
    statuses: [],
    observeSession: createSessionWorkerLivenessReader(database, [], undefined, {
      includeResumeGuidance: true
    }),
    limit: 1,
    now
  }).workers[0]
}
