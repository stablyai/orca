import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeOverlayOpenCodePluginAtomically } from '../../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { safeRemoveOverlay } from '../../pty/scrollback/overlay-mirror'

export const OPENCODE_OVERLAY_MANIFEST_FILE = '.orca-opencode-overlay-manifest.json'
export type OpenCodeOverlayManifest = {
  topLevelEntries: string[]
  pluginEntries: string[]
  sourceConfigDir?: string
}

export function readOpenCodeOverlayManifest(overlayDir: string): OpenCodeOverlayManifest {
  const empty = { topLevelEntries: [], pluginEntries: [] }
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(overlayDir, OPENCODE_OVERLAY_MANIFEST_FILE), 'utf8')
    )
    if (!parsed || typeof parsed !== 'object') {
      return empty
    }
    return {
      ...('sourceConfigDir' in parsed && typeof parsed.sourceConfigDir === 'string'
        ? { sourceConfigDir: parsed.sourceConfigDir }
        : {}),
      topLevelEntries:
        'topLevelEntries' in parsed && Array.isArray(parsed.topLevelEntries)
          ? parsed.topLevelEntries.filter((entry): entry is string => typeof entry === 'string')
          : [],
      pluginEntries:
        'pluginEntries' in parsed && Array.isArray(parsed.pluginEntries)
          ? parsed.pluginEntries.filter((entry): entry is string => typeof entry === 'string')
          : []
    }
  } catch {
    return empty
  }
}

export function writeOpenCodeOverlayManifest(
  overlayDir: string,
  manifest: OpenCodeOverlayManifest
): void {
  // Atomic: a torn write reads as empty, so mirrored entries are never cleared. One attempt, so a lock cannot stall the launch.
  writeOverlayOpenCodePluginAtomically(
    join(overlayDir, OPENCODE_OVERLAY_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    1
  )
}

export function clearOpenCodeOverlayManifestEntries(
  overlayDir: string,
  manifest: OpenCodeOverlayManifest,
  pluginFileName: string
): void {
  const pluginEntries = manifest.pluginEntries.filter((entryName) => entryName !== pluginFileName)
  for (const { root, entryNames } of [
    { root: overlayDir, entryNames: manifest.topLevelEntries },
    { root: join(overlayDir, 'plugins'), entryNames: pluginEntries }
  ]) {
    for (const entryName of entryNames) {
      safeRemoveOverlay(join(root, entryName), root)
    }
  }
}
