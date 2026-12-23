import type { RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

export function isConsentDesktop(context: RpcContext) {
  const { callerScope, caller, clientKind, plugin, orchestrationCaller } = context
  return !(
    plugin ||
    clientKind === 'mobile' ||
    orchestrationCaller !== undefined ||
    !isPersonCaller(context) ||
    !(
      (callerScope?.kind === 'owner' && caller?.kind === 'desktop') ||
      (callerScope?.kind === 'runtime-paired' &&
        !callerScope.browser &&
        caller?.kind === 'paired-device')
    )
  )
}
