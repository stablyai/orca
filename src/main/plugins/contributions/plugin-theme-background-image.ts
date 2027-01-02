import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parsePluginAppThemeArtifact } from '../../../shared/plugins/artifacts/plugin-theme-artifact'
import type {
  PluginThemeBackground,
  PluginThemeBackgroundArtifact
} from '../../../shared/plugins/artifacts/plugin-theme-background'
import { pluginInstalledImageUrl } from '../../../shared/plugins/images/plugin-image-url'
import { PLUGIN_THEME_MAX_BYTES } from '../artifacts/plugin-artifact-validation'
import {
  isInsidePluginRoot,
  readContainedPluginArtifactText
} from '../artifacts/plugin-contained-artifact'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

const THEME_BACKGROUND_SLOT = /^theme-(0|[1-9]\d{0,2})(-video)?$/

/** The renderer-facing image and video. Bytes are checked when served, not here: registering every
 *  theme of every plugin would otherwise read megabytes per theme that nobody may select. */
export async function resolvePluginThemeBackground(
  plugin: Pick<ValidDiscoveredPlugin, 'isDev' | 'pluginKey' | 'rootDir' | 'contentHash'>,
  themeIndex: number,
  background: PluginThemeBackgroundArtifact | undefined
): Promise<PluginThemeBackground | undefined> {
  const contentHash = plugin.isDev ? 'dev' : plugin.contentHash
  if (!background || !contentHash || themeIndex < 0) {
    return undefined
  }
  const url = async (slot: string, path: string) => {
    const base = pluginInstalledImageUrl(plugin.pluginKey, contentHash, slot)
    return plugin.isDev ? `${base}?v=${await devFileVersion(plugin.rootDir, path)}` : base
  }
  const [imageUrl, videoUrl] = await Promise.all([
    url(`theme-${themeIndex}`, background.path),
    background.videoPath ? url(`theme-${themeIndex}-video`, background.videoPath) : undefined
  ])
  return {
    url: imageUrl,
    ...(videoUrl ? { videoUrl } : {}),
    opacity: background.opacity,
    chatOpacity: background.chatOpacity,
    size: background.size,
    position: background.position
  }
}

// Why per file: a dev URL is otherwise fixed, so the renderer keeps the image it decoded before an
// edit; keying on the folder's edit count would also refetch it, and restart a video, on unrelated saves.
async function devFileVersion(rootDir: string, path: string): Promise<string> {
  try {
    const [rootReal, artifactReal] = await Promise.all([
      realpath(resolve(rootDir)),
      realpath(resolve(rootDir, ...path.split(/[\\/]/)))
    ])
    if (!isInsidePluginRoot(rootReal, artifactReal)) {
      return 'missing'
    }
    const file = await stat(artifactReal)
    return file.isFile() ? `${file.ino}-${file.size}-${file.mtimeMs}-${file.ctimeMs}` : 'missing'
  } catch {
    return 'missing'
  }
}

/** The file behind a `theme-<index>` (image) or `theme-<index>-video` URL slot, re-read from the
 *  theme file on each request. */
export async function pluginThemeBackgroundFile(
  plugin: ValidDiscoveredPlugin,
  slot: string
): Promise<{ video: boolean; path: string } | null> {
  const [, index, video] = THEME_BACKGROUND_SLOT.exec(slot) ?? []
  const contribution =
    index === undefined ? undefined : plugin.manifest.contributes.themes[Number(index)]
  if (!contribution) {
    return null
  }
  const text = await readContainedPluginArtifactText(
    plugin.rootDir,
    contribution.path,
    PLUGIN_THEME_MAX_BYTES
  )
  const background = parsePluginAppThemeArtifact(text).background
  const path = video ? background?.videoPath : background?.path
  return path ? { video: video !== undefined, path } : null
}
