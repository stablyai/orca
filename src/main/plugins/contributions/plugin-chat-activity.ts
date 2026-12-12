import {
  CHAT_ACTIVITY_FILE,
  pluginChatActivitySchema,
  type PluginChatActivity
} from '../../../shared/plugins/contributions/plugin-chat-activity'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { readContainedPluginArtifactText } from '../artifacts/plugin-contained-artifact'
export async function readPluginChatActivity(
  root: string,
  manifest: PluginManifest
): Promise<PluginChatActivity | undefined> {
  if (manifest.manifestVersion !== 2 || !manifest.contributes.mcpServers.length) {
    return undefined
  }
  try {
    const json = await readContainedPluginArtifactText(root, CHAT_ACTIVITY_FILE, 16 * 1024)
    const activity = pluginChatActivitySchema.parse(JSON.parse(json))
    const declared = new Set(manifest.contributes.mcpServers.map((server) => server.name))
    return activity.tools.every((row) => declared.has(row.server)) ? activity : undefined
  } catch {
    return undefined
  }
}
