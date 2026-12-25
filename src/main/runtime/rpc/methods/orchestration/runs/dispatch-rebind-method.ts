import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import { handoffDispatch } from '../../../../orchestration/db/dispatch-context/dispatch-assignee-rebind'
import { DispatchRebindParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-dispatch-rebind-params'

export const DISPATCH_REBIND_METHOD = defineOrchestrationMethod({
  name: 'orchestration.dispatchRebind',
  permission: 'workspace',
  share: 'not-shared',
  params: DispatchRebindParams,
  access: {
    kind: 'localOnly',
    targets: { dispatch: 'dispatch', to: 'worker' },
    rule: ({ ctx }) => {
      const caller = ctx.runtime.verifyOrchestrationCompatibilityCaller(
        ctx.orchestrationCompatibilityEvidence
      )
      if (!caller || caller.hostScope.kind !== 'local') {
        throw new OrchestrationError(
          'no_active_sender_terminal',
          'Run the handoff from an attested local worker or coordinator terminal.'
        )
      }
      return caller
    }
  },
  handler: ({ dispatch: id, to }, { runtime }, caller) => {
    const db = runtime.getOrchestrationDb()
    const dispatch = db.getDispatchContextById(id)
    if (!dispatch) {
      throw new OrchestrationError('dispatch_not_found', `Dispatch ${id} was not found.`)
    }
    const run = db.getCurrentRunForPane(caller.paneKey)
    const coordinator =
      run?.id === dispatch.run_id &&
      run.coordinator_handle === caller.terminalHandle &&
      !run.coordinator_orca_session_id
    const current =
      dispatch.assignee_handle === caller.terminalHandle &&
      dispatch.process_incarnation === caller.processIncarnation &&
      dispatch.assignee_pane_key &&
      isEquivalentPaneKey(dispatch.assignee_pane_key, caller.paneKey)
    if (!current && !coordinator) {
      throw new OrchestrationError(
        'consumer_fenced',
        `Only the current worker or its Run coordinator can hand off this Dispatch.${
          run?.id === dispatch.run_id
            ? ` If this terminal is the Run coordinator after its process was replaced, rebind the Run first: orca orchestration run-use --id ${run.id}.`
            : ''
        }`
      )
    }
    const source =
      dispatch.assignee_handle &&
      runtime.getOrchestrationDispatchAuthority(dispatch.assignee_handle)
    const target = runtime.getOrchestrationDispatchAuthority(to)
    if (
      !source ||
      !source.ptyId ||
      !source.paneKey ||
      !source.processIncarnation ||
      !dispatch.assignee_pane_key ||
      !isEquivalentPaneKey(source.paneKey, dispatch.assignee_pane_key) ||
      source.processIncarnation !== dispatch.process_incarnation ||
      !target?.ptyId ||
      !target.paneKey ||
      !target.processIncarnation ||
      !target.launchTokenHash
    ) {
      throw new OrchestrationError(
        'stable_pane_required',
        target && !target.launchTokenHash
          ? 'The target terminal is not an agent terminal launched by Orca; a plain shell cannot receive the Dispatch. Start the successor with an agent launch in the same worktree.'
          : 'Hand off before closing the old terminal. Both terminals must have a live pane and process.'
      )
    }
    if (
      source.hostScope.kind !== 'local' ||
      target.hostScope.kind !== 'local' ||
      !source.worktreeId ||
      target.worktreeId !== source.worktreeId ||
      target.ptyId === source.ptyId ||
      isEquivalentPaneKey(source.paneKey, target.paneKey)
    ) {
      throw new OrchestrationError(
        'invalid_argument',
        'Choose a different live terminal in the same local worktree.'
      )
    }
    const result = handoffDispatch(db, dispatch, {
      handle: to,
      paneKey: target.paneKey,
      processIncarnation: target.processIncarnation,
      launchTokenHash: target.launchTokenHash,
      worktreeId: target.worktreeId,
      hostScope: JSON.stringify(target.hostScope)
    })
    // An unfiltered waiter parks the pointer-delivery pass; cancel it so the successor's pending mail delivers now.
    runtime.cancelMessageWaiters(`dispatch:${id}`)
    runtime.deliverPendingMessagesForHandle(`dispatch:${id}`)
    return { dispatch: result, reboundBy: caller.terminalHandle }
  }
})
