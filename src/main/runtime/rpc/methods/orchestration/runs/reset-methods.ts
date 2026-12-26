import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { ResetParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { structuredWorkerIdentities } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { listLiveRemoteRunLinkEnvironments } from '../../../../orchestration/db/remote-owned/remote-run-links'
import { releaseWorkerAgentFallbackMail } from '../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'

export const ORCHESTRATION_RESET_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.reset',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ResetParams,
    handler: (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      // Removed mail may still wait as cards in chats; their send records outlive the reset until
      // those cards are deleted, and the reset never waits on that.
      const resetting = <T>(result: T): T => {
        runtime.withdrawStaleChatMail()
        runtime.releaseUsageLimitStalls()
        releaseWorkerAgentFallbackMail(runtime)
        return result
      }
      // Workers' records go with their Dispatches: a kept-open worker chat is then read by its stamp.
      const resettingWork = <T>(result: T): T => {
        structuredWorkerIdentities.clear()
        return resetting(result)
      }
      if (params.all) {
        runtime.stopOrchestrationFederationRelay()
        db.resets.resetAll()
        runtime.disposeChatWorkerModelWaits()
        resumeOwedCancels(runtime)
        return resettingWork({ reset: 'all' })
      }
      if (params.tasks) {
        runtime.stopOrchestrationFederationRelay()
        const removed = db.resets.resetTasks()
        runtime.disposeChatWorkerModelWaits()
        resumeOwedCancels(runtime)
        return resettingWork(removed ? { reset: 'tasks', removed } : { reset: 'tasks' })
      }
      if (params.messages) {
        db.resets.resetMessages()
        return resetting({ reset: 'messages' })
      }
      throw new Error('Invalid reset scope')
    }
  })
]

/** A reset owes each paired server a cancel of the Runs it coordinated there; their pull loop sends it. */
function resumeOwedCancels(runtime: OrcaRuntimeService): void {
  if (listLiveRemoteRunLinkEnvironments(runtime.getOrchestrationDb()).length > 0) {
    runtime.ensureOrchestrationFederationRelay()
  }
}
