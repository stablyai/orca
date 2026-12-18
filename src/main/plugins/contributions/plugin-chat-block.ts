import { PLUGIN_CHAT_BLOCK_MAX_BYTES } from '../../../shared/plugins/contributions/plugin-chat-block-contribution'
import { readContainedPluginArtifactBytes } from '../artifacts/plugin-contained-artifact'
import { verifyHashAddressedPluginContent } from '../artifacts/plugin-content-integrity'
import type { PluginService } from '../plugin-service'

/** Only renderer bytes cross IPC. The caller cannot supply a path or send a chat message. */
export async function readApprovedChatBlock(
  service: Pick<PluginService, 'findApprovedPlugin'>,
  pluginKey: string,
  language: string
): Promise<Uint8Array | null> {
  const plugin = service.findApprovedPlugin(pluginKey)
  const block = plugin?.manifest.contributes.chatBlocks.find((entry) => entry.language === language)
  if (!plugin || !block) {
    return null
  }
  const integrity = await verifyHashAddressedPluginContent({ ...plugin, devFolder: plugin.isDev })
  if (!integrity.ok) {
    return null
  }
  const bytes = await readContainedPluginArtifactBytes(
    plugin.rootDir,
    block.entry,
    PLUGIN_CHAT_BLOCK_MAX_BYTES
  )
  return service.findApprovedPlugin(pluginKey) === plugin ? Uint8Array.from(bytes) : null
}
