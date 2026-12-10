import { z } from 'zod'
import { isPluginDeclarativeImageSource } from '../../../../shared/plugins/declarative/plugin-declarative-content-props'
import { pluginRegisteredImageSha } from '../../../../shared/plugins/images/plugin-registered-image'
import type { PluginRegisteredImage } from '../../media/plugin-registered-images'
import {
  PLUGIN_IMAGE_MIME,
  readPluginImageHeader
} from '../../../../shared/plugins/images/plugin-image-format'
import { readContainedPluginArtifactBytes } from '../../artifacts/plugin-contained-artifact'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

/** One `Image` (or Markdown image) file; larger images belong in the plugin's own HTML panels. */
export const PLUGIN_PANEL_IMAGE_MAX_BYTES = 8 * 1024 * 1024

export const pluginPanelImageRequestSchema = lazyZodSchema(() =>
  z
    .object({
      sessionToken: z.string().min(1).max(256),
      path: z.string().max(512).refine(isPluginDeclarativeImageSource)
    })
    .strict()
)

export type PluginPanelImage = { contentType: string; bytes: Uint8Array }

/**
 * Bytes of an image file inside the plugin behind a live components-panel session, read with the
 * same containment rules as the plugin's frame assets and the same header check as its declared
 * images (a static PNG, JPEG or WebP within bounds, judged before any decoder runs), or an image
 * that panel's own plugin registered (`orca-image:<sha256>`, checked the same way when its worker
 * registered it). Null for anything else: the renderer never loads a panel image from anywhere but
 * here.
 */
export async function readPluginPanelImage(
  dependencies: {
    resolveComponentsPanelRoot: (sessionToken: string) => string | null
    resolveComponentsPanelPlugin: (sessionToken: string) => string | null
    readRegisteredImage: (pluginKey: string, sha256: string) => PluginRegisteredImage | null
  },
  args: unknown
): Promise<PluginPanelImage | null> {
  const parsed = pluginPanelImageRequestSchema.safeParse(args)
  if (!parsed.success) {
    return null
  }
  const registered = pluginRegisteredImageSha(parsed.data.path)
  if (registered !== null) {
    // Why the session's plugin: one plugin's panel must never show another plugin's images.
    const pluginKey = dependencies.resolveComponentsPanelPlugin(parsed.data.sessionToken)
    return pluginKey ? dependencies.readRegisteredImage(pluginKey, registered) : null
  }
  const rootDir = dependencies.resolveComponentsPanelRoot(parsed.data.sessionToken)
  if (!rootDir) {
    return null
  }
  try {
    const bytes = await readContainedPluginArtifactBytes(
      rootDir,
      parsed.data.path,
      PLUGIN_PANEL_IMAGE_MAX_BYTES
    )
    const info = readPluginImageHeader(bytes)
    return typeof info === 'string'
      ? null
      : { contentType: PLUGIN_IMAGE_MIME[info.format], bytes: new Uint8Array(bytes) }
  } catch {
    return null
  }
}
