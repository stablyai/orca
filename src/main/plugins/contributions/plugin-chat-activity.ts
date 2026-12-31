import { hashPluginTree } from '../artifacts/plugin-content-hash'
import { pluginTreeHashMatches } from '../artifacts/plugin-content-integrity'
import { createHash } from 'node:crypto'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import {
  CHAT_ACTIVITY_FILE,
  pluginChatActivitySchema,
  type PluginChatActivity
} from '#shared/plugins/contributions/plugin-chat-activity'
import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import { readContainedPluginArtifactBytes } from '../artifacts/plugin-contained-artifact'

export async function readPluginChatActivity(
  root: string,
  manifest: PluginManifest
): Promise<{ activity: PluginChatActivity; digest: string } | undefined> {
  if (manifest.manifestVersion !== 2 || !manifest.contributes.mcpServers.length) {
    return undefined
  }
  try {
    const bytes = await readContainedPluginArtifactBytes(root, CHAT_ACTIVITY_FILE, 16 * 1024)
    const json = withoutByteOrderMark(bytes.toString('utf8'))
    const activity = pluginChatActivitySchema.parse(JSON.parse(json))
    const declared = new Set(manifest.contributes.mcpServers.map((server) => server.name))
    return activity.tools.every((row) => declared.has(row.server))
      ? { activity, digest: createHash('sha256').update(bytes).digest('hex') }
      : undefined
  } catch {
    return undefined
  }
}

export async function installedPluginChatActivity(
  root: string,
  manifest: PluginManifest,
  expectedHash: string
) {
  const snapshot = await readPluginChatActivity(root, manifest)
  if (!snapshot) {
    return undefined
  }
  const fileDigests = new Map<string, string>()
  const tree = await hashPluginTree(root, { fileDigests })
  if (!tree.ok || !pluginTreeHashMatches(tree.hash, expectedHash)) {
    return undefined
  }
  const matches = [...fileDigests].filter(([file]) => file.toLowerCase() === CHAT_ACTIVITY_FILE)
  return matches.length === 1 && matches[0]?.[1] === snapshot.digest ? snapshot.activity : undefined
}
