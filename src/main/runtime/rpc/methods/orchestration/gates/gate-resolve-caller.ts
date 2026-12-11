import { isAgentRpcCaller, type RpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { findCallerWorkerDispatches } from '../../../../orchestration/db/runs/worker-run-binding'
import type { GateResolver } from '../../../../orchestration/db/decision-gates/gate-resolver'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { orchestrationCallerIdentity } from '../runs/run-scope'

/** The desktop window and a person's paired device are the board. An unstamped caller is not:
 * the local CLI socket stamps `local-cli`, and a missing stamp is not a window. */
function isBoardCaller(caller: RpcCallerIdentity | undefined): boolean {
  return caller !== undefined && !isAgentRpcCaller(caller)
}

function present(value: string | null | undefined): string | null {
  return value && value.length > 0 ? value : null
}

/** Who may resolve is decided earlier (the bound coordinator). This only records which caller succeeded. */
export function gateResolverForCall(input: {
  runtime: OrcaRuntimeService
  from: string | undefined
  caller: RpcCallerIdentity | undefined
  orchestrationCaller: OrchestrationEntryCaller | undefined
  runId: string
}): GateResolver {
  const handle = present(input.from)
  if (isBoardCaller(input.caller)) {
    return { kind: 'board', handle, dispatch_id: null, run_id: input.runId }
  }
  const dispatch = handle ? activeWorkerDispatch(input, handle) : undefined
  if (dispatch) {
    return {
      kind: 'dispatch',
      handle: handle ?? present(dispatch.assignee_handle),
      dispatch_id: dispatch.id,
      run_id: input.runId
    }
  }
  return { kind: 'terminal', handle, dispatch_id: null, run_id: input.runId }
}

function activeWorkerDispatch(
  input: {
    runtime: OrcaRuntimeService
    orchestrationCaller: OrchestrationEntryCaller | undefined
  },
  handle: string
) {
  const party = orchestrationCallerIdentity(input.runtime, {
    handle,
    session: input.orchestrationCaller,
    paneKey: input.orchestrationCaller
      ? undefined
      : (input.runtime.getTerminalPaneKey(handle) ?? undefined)
  })
  return findCallerWorkerDispatches(input.runtime.getOrchestrationDb(), party)[0]
}
