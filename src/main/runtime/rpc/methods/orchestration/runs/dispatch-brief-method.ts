import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  authorizeDispatchBriefAccess,
  buildStoredDispatchBriefPreamble
} from '../../../../orchestration/workers/launch/dispatch-brief-delivery'
import { ensureReadOnlyBaseline } from '../../../../orchestration/workers/readonly/worker-readonly-check'
import { BriefParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'

export const ORCHESTRATION_BRIEF_METHOD = defineOrchestrationMethod({
  name: 'orchestration.brief',
  permission: 'workspace',
  share: 'not-shared',
  params: BriefParams,
  access: { kind: 'reads', targets: { dispatch: 'dispatch' } },
  handler: async (params, ctx) => {
    const { runtime } = ctx
    const db = runtime.getOrchestrationDb()
    let dispatch = db.getDispatchContextById(params.dispatch)
    if (!dispatch) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Dispatch ${params.dispatch} was not found.`
      )
    }
    const task = db.getTask(dispatch.task_id)
    if (!task) {
      throw new OrchestrationError('task_not_found', `Task ${dispatch.task_id} was not found.`)
    }
    const { stampFetched } = authorizeDispatchBriefAccess({ dispatch, db, runtime, ctx })
    if (stampFetched) {
      await ensureReadOnlyBaseline(runtime, db, dispatch.id)
      // The wait can span the launch that binds the worker named in the brief.
      dispatch = db.getDispatchContextById(dispatch.id) ?? dispatch
    }
    const preamble = buildStoredDispatchBriefPreamble({
      runtime,
      db,
      dispatch,
      task,
      devMode: params.devMode
    })
    const fetchedAt = stampFetched
      ? db.recordDispatchBriefFetched(dispatch.id)
      : dispatch.brief_fetched_at
    return {
      dispatchId: dispatch.id,
      taskId: task.id,
      fetchedAt,
      preamble
    }
  }
})
