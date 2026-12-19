import { PLUGIN_CHAT_BLOCK_MAX_BYTES } from '../../../shared/plugins/contributions/plugin-chat-block-contribution'
import { normalizePluginManifestEntryPath } from '../../../shared/plugins/installation/plugin-path-safety'
import {
  readVerifiedPluginArtifact,
  verifyPluginFrameTree
} from '../panels/frame-serving/plugin-frame-integrity'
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
  try {
    const digests = await verifyPluginFrameTree(plugin)
    const { bytes } = await readVerifiedPluginArtifact(
      plugin.rootDir,
      digests,
      normalizePluginManifestEntryPath(block.entry),
      PLUGIN_CHAT_BLOCK_MAX_BYTES
    )
    return service.findApprovedPlugin(pluginKey) === plugin ? Uint8Array.from(bytes) : null
  } catch {
    // Missing or changed renderers leave the original code visible.
    return null
  }
}
