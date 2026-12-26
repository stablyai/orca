import { STATUS_METHODS } from './host-management/status'
import { SIDEBAR_INPUT_METHODS } from './sidebar-inputs/sidebar-inputs'
import { CLIENT_EVENT_METHODS } from './client-events/client-events'
import {
  LAYOUT_APPLY_METHODS,
  LAYOUT_VIEW_REPORT_METHODS,
  WORKSPACE_LAYOUT_METHODS
} from './workspace-layout/workspace-layout'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type { LazyRpcMethodGroup } from '../lazy-rpc-method-group'
import { DEFAULT_LAZY_RPC_METHOD_GROUPS } from './lazy-rpc-method-groups'

export { DEFAULT_LAZY_RPC_METHOD_GROUPS }

export const EAGER_CORE_RPC_METHODS = [...STATUS_METHODS] as const

export const EAGER_SERVICE_RPC_METHODS = [
  ...WORKSPACE_LAYOUT_METHODS,
  // Register main-owned layout commands.
  ...LAYOUT_APPLY_METHODS,
  ...LAYOUT_VIEW_REPORT_METHODS,
  ...CLIENT_EVENT_METHODS,
  // Switch point: a window-fed build publishes no sidebar input.
  ...(ORCA_SIDEBAR_INPUTS_IS_MAIN ? SIDEBAR_INPUT_METHODS : [])
] as const

export const EAGER_RPC_METHODS = [...EAGER_CORE_RPC_METHODS, ...EAGER_SERVICE_RPC_METHODS] as const

export const DEFAULT_RPC_DISPATCH_CONFIG: {
  readonly methods: typeof EAGER_RPC_METHODS
  readonly lazyGroups: readonly LazyRpcMethodGroup[]
} = {
  methods: EAGER_RPC_METHODS,
  lazyGroups: DEFAULT_LAZY_RPC_METHOD_GROUPS
}
