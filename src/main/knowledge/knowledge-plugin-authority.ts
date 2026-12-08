import { getPluginServiceForRpc } from '../runtime/rpc/methods/plugins/plugin-rpc-slots'

export function approvedKnowledgePlugin() {
  const plugin = optionalApprovedKnowledgePlugin()
  if (!plugin) {
    throw new Error('The Knowledge plugin is not enabled and approved')
  }
  return plugin
}

export function optionalApprovedKnowledgePlugin() {
  const service = getPluginServiceForRpc()
  const discovered = service
    ?.getDiscovered()
    .find((entry) => 'manifest' in entry && entry.manifest.id === 'knowledge')
  const key = discovered && 'manifest' in discovered ? discovered.pluginKey : undefined
  const assertCurrent = () => {
    if (
      !key ||
      !service
        ?.findApprovedPlugin(key)
        ?.manifest.capabilities.some((entry) => entry.kind === 'knowledge:read')
    ) {
      throw new Error('The Knowledge plugin is not enabled and approved')
    }
  }
  if (
    !key ||
    !service
      ?.findApprovedPlugin(key)
      ?.manifest.capabilities.some((entry) => entry.kind === 'knowledge:read')
  ) {
    return null
  }
  assertCurrent()
  return {
    assertCurrent,
    watchRevocation: (revoke: () => void) =>
      service!.onChanged(() => {
        try {
          assertCurrent()
        } catch {
          revoke()
        }
      })
  }
}
