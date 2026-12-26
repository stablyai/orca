import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parsePluginAppThemeArtifact } from '../../../shared/plugins/artifacts/plugin-theme-artifact'
import type {
  PluginThemeBackground,
  PluginThemeBackgroundArtifact
} from '../../../shared/plugins/artifacts/plugin-theme-background'
import type {
  PluginComposerDecoration,
  PluginComposerDecorationArtifact
} from '../../../shared/plugins/artifacts/plugin-theme-composer-decoration'
import { pluginInstalledImageUrl } from '../../../shared/plugins/images/plugin-image-url'
import { PLUGIN_THEME_MAX_BYTES } from '../artifacts/plugin-artifact-validation'
import {
  isInsidePluginRoot,
  readContainedPluginArtifactText
} from '../artifacts/plugin-contained-artifact'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

const THEME_MEDIA_SLOT = /^theme-(0|[1-9]\d{0,2})(-video|-composer(?:-sprite|-corner)?)?$/
type ThemePlugin = Pick<ValidDiscoveredPlugin, 'isDev' | 'pluginKey' | 'rootDir' | 'contentHash'>

function themeAssetUrls(plugin: ThemePlugin, themeIndex: number) {
  const contentHash = plugin.isDev ? 'dev' : plugin.contentHash
  if (!contentHash || themeIndex < 0) {
    return undefined
  }
  return async (suffix: string, path: string) => {
    const base = pluginInstalledImageUrl(
      plugin.pluginKey,
      contentHash,
      `theme-${themeIndex}${suffix}`
    )
    return plugin.isDev ? `${base}?v=${await devFileVersion(plugin.rootDir, path)}` : base
  }
}

export async function resolvePluginComposerDecoration(
  plugin: ThemePlugin,
  themeIndex: number,
  decoration: PluginComposerDecorationArtifact | undefined
): Promise<PluginComposerDecoration | undefined> {
  const url = themeAssetUrls(plugin, themeIndex)
  if (!decoration || !url) {
    return undefined
  }
  const [strip, spriteUrl, cornerUrl] = await Promise.all([
    decoration.path ? url('-composer', decoration.path) : undefined,
    decoration.spritePath ? url('-composer-sprite', decoration.spritePath) : undefined,
    decoration.cornerPath ? url('-composer-corner', decoration.cornerPath) : undefined
  ])
  return {
    ...(strip ? { url: strip } : {}),
    ...(spriteUrl ? { spriteUrl } : {}),
    ...(cornerUrl ? { cornerUrl } : {})
  }
}

/** The renderer-facing image and video. Bytes are checked when served, not here: registering every
 *  theme of every plugin would otherwise read megabytes per theme that nobody may select. */
export async function resolvePluginThemeBackground(
  plugin: ThemePlugin,
  themeIndex: number,
  background: PluginThemeBackgroundArtifact | undefined
): Promise<PluginThemeBackground | undefined> {
  const url = themeAssetUrls(plugin, themeIndex)
  if (!background || !url) {
    return undefined
  }
  const [imageUrl, videoUrl] = await Promise.all([
    url('', background.path),
    background.videoPath ? url('-video', background.videoPath) : undefined
  ])
  return {
    url: imageUrl,
    ...(videoUrl ? { videoUrl } : {}),
    opacity: background.opacity,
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

/** Resolve only slots declared by the theme, re-reading the file on each request. */
export async function pluginThemeMediaFile(
  plugin: ValidDiscoveredPlugin,
  slot: string
): Promise<{ kind: 'video' | 'theme-background' | 'theme-composer'; path: string } | null> {
  const [, index, suffix] = THEME_MEDIA_SLOT.exec(slot) ?? []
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
  const { background, composerDecoration } = parsePluginAppThemeArtifact(text)
  if (suffix === '-composer-corner') {
    const path = composerDecoration?.cornerPath
    return path ? { kind: 'theme-composer', path } : null
  }
  if (suffix === '-composer' || suffix === '-composer-sprite') {
    const path = suffix === '-composer' ? composerDecoration?.path : composerDecoration?.spritePath
    return path ? { kind: 'theme-composer', path } : null
  }
  const path = suffix ? background?.videoPath : background?.path
  return path ? { kind: suffix ? 'video' : 'theme-background', path } : null
}
