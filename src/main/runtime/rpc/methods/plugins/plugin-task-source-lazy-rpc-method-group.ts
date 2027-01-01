import { prefixRpcMethodGroup } from '../../lazy-rpc-method-group'

/** Loads plugins.invokeTaskSource on first use; listed before the `plugins.` prefix group, which
 *  would otherwise claim the name. */
export const PLUGIN_TASK_SOURCE_LAZY_RPC_METHOD_GROUP = prefixRpcMethodGroup(
  [],
  async () => (await import('./plugin-task-sources')).PLUGIN_TASK_SOURCE_METHODS,
  { exactNames: ['plugins.invokeTaskSource'] }
)
