import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { DECLARED_RPC_CALLERS } from '../callers/declared-rpc-callers.generated'

// Execution-host routes follow the configured target; paired-desktop routes stay with the relaying Mac, even when the call names a server;
// default-scope-host routes follow the target, else the Mac's default host; provider calls run with the repo host's login.
export type MobileRpcMethodRoute = 'execution-host' | 'paired-desktop' | 'default-scope-host'

// With the switch off this host does not serve these, so a phone is refused as for any unknown method.
const SWITCHED_OFF_METHODS: ReadonlySet<string> = new Set(
  ORCA_SIDEBAR_INPUTS_IS_MAIN ? [] : ['ui.setCollapsed', 'sidebarInputs.read']
)

/** Each method's declared `callers.phone`. This table also defines mobile allowlisting. */
export const MOBILE_RPC_METHOD_ROUTES: ReadonlyMap<string, MobileRpcMethodRoute> = new Map(
  Object.entries(DECLARED_RPC_CALLERS).flatMap(([method, { phone }]) =>
    phone === 'refused' || SWITCHED_OFF_METHODS.has(method) ? [] : [[method, phone] as const]
  )
)

export const MOBILE_TASK_FILE_METHODS: ReadonlySet<string> = new Set(
  Object.entries(DECLARED_RPC_CALLERS).flatMap(([method, { phoneTaskFiles }]) =>
    phoneTaskFiles ? [method] : []
  )
)
