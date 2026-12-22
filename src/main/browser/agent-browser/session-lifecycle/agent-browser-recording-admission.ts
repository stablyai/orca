import { assertTeamAllowsBrowserUse } from '../../browser-team-policy'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../../runtime/rpc/callers/rpc-caller-identity'

/** The Browser Use check an agent's command passed, to run again for work it left running. */
export function captureBrowserUseAdmission(): () => void {
  return isAgentRpcCaller(getActiveRpcCaller()) ? assertTeamAllowsBrowserUse : () => {}
}
