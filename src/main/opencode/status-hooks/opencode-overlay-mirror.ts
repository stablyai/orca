import { mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { mirrorEntry } from '../../pty/scrollback/overlay-mirror'
import {
  clearOpenCodeOverlayManifestEntries,
  readOpenCodeOverlayManifest,
  writeOpenCodeOverlayManifest,
  type OpenCodeOverlayManifest
} from './opencode-overlay-manifest'
import { openCodeTuiPluginDirName } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'

/** Link config for live user edits; keep plugins real so Orca can install a sibling. */
export function mirrorOpenCodeUserConfig(options: {
  sourceDir: string
  overlayDir: string
  pluginFileName: string
  tuiOnlyDirectory: string | undefined
  installsTuiPlugin: boolean
}): void {
  const { sourceDir, overlayDir, pluginFileName, tuiOnlyDirectory, installsTuiPlugin } = options
  const previousManifest = readOpenCodeOverlayManifest(overlayDir)
  clearOpenCodeOverlayManifestEntries(overlayDir, previousManifest, pluginFileName)

  const nextManifest: OpenCodeOverlayManifest = {
    topLevelEntries: [],
    pluginEntries: [],
    sourceConfigDir: sourceDir
  }

  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = join(sourceDir, entry.name)
    if (entry.name === 'plugins') {
      const isSymlink = entry.isSymbolicLink()
      let isLinkPointingToDir = false
      if (isSymlink) {
        try {
          isLinkPointingToDir = statSync(sourcePath).isDirectory()
        } catch {
          isLinkPointingToDir = false
        }
      }
      if ((!isSymlink && entry.isDirectory()) || isLinkPointingToDir) {
        const resolvedSource = isLinkPointingToDir ? realpathSync(sourcePath) : sourcePath
        const overlayPluginsDir = join(overlayDir, 'plugins')
        mkdirSync(overlayPluginsDir, { recursive: true })
        for (const pluginEntry of readdirSync(resolvedSource, { withFileTypes: true })) {
          if (
            pluginEntry.name === pluginFileName ||
            pluginEntry.name === tuiOnlyDirectory ||
            (installsTuiPlugin && pluginEntry.name === openCodeTuiPluginDirName(pluginFileName))
          ) {
            continue
          }
          mirrorEntry(
            join(resolvedSource, pluginEntry.name),
            join(overlayPluginsDir, pluginEntry.name)
          )
          nextManifest.pluginEntries.push(pluginEntry.name)
        }
        continue
      }
    }
    mirrorEntry(sourcePath, join(overlayDir, entry.name))
    nextManifest.topLevelEntries.push(entry.name)
  }

  writeOpenCodeOverlayManifest(overlayDir, nextManifest)
}
