import { parseDispatchBriefContext } from '../../../../orchestration/db/dispatch-context/dispatch-brief'
import { confirmUnknownWorkerStart } from '../../../../orchestration/workers/turn-stops/worker-working-observation'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  authorizeDispatchBriefAccess,
  buildStoredDispatchBriefPreamble
} from '../../../../orchestration/workers/launch/dispatch-brief-delivery'
import { resolveWorkspaceProjectSharedMemory } from '../../../../../bots/workspaces/project-shared-memory'
import { BriefParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'

export const ORCHESTRATION_BRIEF_METHOD = defineOrchestrationMethod({
  name: 'orchestration.brief',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BriefParams,
  access: { kind: 'reads', targets: { dispatch: 'dispatch' } },
  handler: async (params, ctx) => {
    const { runtime } = ctx
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const dispatch = db.dispatches.getDispatchContextById(params.dispatch)
    if (!dispatch) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Dispatch ${params.dispatch} was not found.`
      )
    }
    const task = db.tasks.getTask(dispatch.task_id)
    if (!task) {
      throw new OrchestrationError('task_not_found', `Task ${dispatch.task_id} was not found.`)
    }
    const { stampFetched } = authorizeDispatchBriefAccess({ dispatch, db, runtime, ctx })
    let sharedProjectMemory: string | undefined
    if (!dispatch.assignee_orca_session_id) {
      const worktreeId = db.workerDispatches.getWorkerDispatch(dispatch.id)?.worktree_id
      if (worktreeId) {
        try {
          sharedProjectMemory =
            (await resolveWorkspaceProjectSharedMemory({
              workspaceId: worktreeId,
              store: runtime.parts.host.requireStore()
            })) ?? undefined
        } catch {
          sharedProjectMemory = undefined
        }
      }
    }
    const preamble = buildStoredDispatchBriefPreamble({
      runtime,
      db,
      dispatch,
      task,
      devMode: params.devMode,
      ...(sharedProjectMemory ? { sharedProjectMemory } : {})
    })
    let fetchedAt = dispatch.brief_fetched_at
    if (stampFetched) {
      const firstResumedRead =
        !fetchedAt && parseDispatchBriefContext(dispatch.brief_context)?.briefOnResume === true
      fetchedAt = db.dispatchBriefs.recordDispatchBriefFetched(dispatch.id, firstResumedRead)
      if (firstResumedRead) {
        confirmUnknownWorkerStart(db, dispatch.id)
      }
    }
    return {
      dispatchId: dispatch.id,
      taskId: task.id,
      fetchedAt,
      preamble
    }
  }
})
