import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { prefixRpcMethodGroup, type LazyRpcMethodGroup } from '../../lazy-rpc-method-group'

export const LAZY_LAYOUT_RPC_METHOD_GROUP: LazyRpcMethodGroup = prefixRpcMethodGroup(
  ['layout.'],
  async () => {
    const { LAYOUT_APPLY_METHODS, LAYOUT_VIEW_REPORT_METHODS, WORKSPACE_LAYOUT_METHODS } =
      await import('./workspace-layout')
    return [
      ...WORKSPACE_LAYOUT_METHODS,
      // Switch point: a window-owned build registers no layout command.
      ...(ORCA_LAYOUT_OWNER_IS_MAIN ? [...LAYOUT_APPLY_METHODS, ...LAYOUT_VIEW_REPORT_METHODS] : [])
    ]
  },
  { streamingNames: ['layout.subscribe'] }
)
