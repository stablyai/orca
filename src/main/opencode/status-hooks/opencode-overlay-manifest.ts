import { writeOverlayOpenCodePluginAtomically } from '../../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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
    const path = join(overlayDir, OPENCODE_OVERLAY_MANIFEST_FILE)
    const file = lstatSync(path)
    if (!file.isFile() || file.nlink !== 1) {
      return empty
    }
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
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
  writeOverlayOpenCodePluginAtomically(
    join(overlayDir, OPENCODE_OVERLAY_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`
  )
}

export function clearOpenCodeOverlayManifestEntries(
  overlayDir: string,
  manifest: OpenCodeOverlayManifest,
  pluginFileName: string
): void {
  for (const [root, entries] of [
    [overlayDir, manifest.topLevelEntries],
    [join(overlayDir, 'plugins'), manifest.pluginEntries.filter((name) => name !== pluginFileName)]
  ] as const) {
    for (const name of entries) {
      safeRemoveOverlay(join(root, name), root)
    }
  }
}
