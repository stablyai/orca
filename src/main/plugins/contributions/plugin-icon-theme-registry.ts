import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type { PluginThemeContribution } from '#shared/plugins/contributions/plugin-content-pack-contributions'
import type {
  PluginIconThemeArtifact,
  PluginIconThemeMetadata,
  PluginIconThemeRegistration
} from '#shared/plugins/artifacts/plugin-icon-theme-artifact'
import { PLUGIN_ICON_THEME_MAX_BYTES } from '../artifacts/plugin-artifact-validation'
import {
  readContainedPluginArtifactText,
  resolveContainedPluginArtifact
} from '../artifacts/plugin-contained-artifact'
import { PluginArtifactPackRegistry } from './plugin-artifact-pack-registry'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { DiscoveredPlugin, ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

const ICON_THEME_TOTAL_SVG_MAX_BYTES = 4 * 1024 * 1024

type IconThemeDescriptor = PluginIconThemeMetadata & {
  rootDir: string
  artifact: PluginIconThemeArtifact
}

/** Lists icon themes cheaply and reads one theme's SVGs only when it is selected. */
export class PluginIconThemeRegistry {
  private readonly descriptors: PluginArtifactPackRegistry<
    PluginThemeContribution,
    IconThemeDescriptor
  >
  private readonly loaded = new Map<string, Promise<PluginIconThemeRegistration>>()

  constructor(contentVerifier: PluginContentVerifier) {
    this.descriptors = new PluginArtifactPackRegistry({
      contentVerifier,
      contributions: (plugin) => plugin.manifest.contributes.iconThemes,
      load: async (plugin, contribution) => {
        const text = await readContainedPluginArtifactText(
          plugin.rootDir,
          contribution.path,
          PLUGIN_ICON_THEME_MAX_BYTES
        )
        const { PLUGIN_ICON_SVG_MAX_BYTES, parsePluginIconThemeArtifact, pluginIconThemeIconRefs } =
          await import('#shared/plugins/artifacts/plugin-icon-theme-artifact')
        const artifact = parsePluginIconThemeArtifact(text)
        // Why the tree hash: SVGs load lazily, so it stands in for their bytes across updates.
        // Dev folders have no tree hash, so in-place SVG edits are caught by file stats instead.
        const svgStamp =
          plugin.contentHash ??
          (await statIconFiles(
            plugin.rootDir,
            [...new Set(pluginIconThemeIconRefs(artifact))],
            PLUGIN_ICON_SVG_MAX_BYTES
          ))
        return {
          id: `plugin:${plugin.pluginKey}/${contribution.id}`,
          pluginKey: plugin.pluginKey,
          label: contribution.title,
          revision: createHash('sha256')
            .update(svgStamp)
            .update('\0')
            .update(text)
            .digest('hex')
            .slice(0, 32),
          rootDir: plugin.rootDir,
          artifact
        }
      }
    })
  }

  list(): PluginIconThemeMetadata[] {
    return this.descriptors
      .list()
      .map(({ id, pluginKey, label, revision }) => ({ id, pluginKey, label, revision }))
  }

  error(pluginKey: string): string | null {
    return this.descriptors.error(pluginKey)
  }

  async reconcile(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean
  ): Promise<void> {
    await this.descriptors.reconcile(discovered, isApproved)
    this.loaded.clear()
  }

  async load(id: string): Promise<PluginIconThemeRegistration | null> {
    const descriptor = this.descriptors.list().find((theme) => theme.id === id)
    if (!descriptor) {
      return null
    }
    let loading = this.loaded.get(id)
    if (!loading) {
      // Keep only the currently active icon theme in memory (up to 4 MiB of SVGs each).
      this.loaded.clear()
      loading = materialize(descriptor)
      this.loaded.set(id, loading)
      void loading.catch(() => {
        if (this.loaded.get(id) === loading) {
          this.loaded.delete(id)
        }
      })
    }
    return loading
  }
}

async function statIconFiles(
  rootDir: string,
  paths: readonly string[],
  svgMaxBytes: number
): Promise<string> {
  const stamps = await Promise.all(
    paths.map(async (path) => {
      try {
        const file = await stat(await resolveContainedPluginArtifact(rootDir, path, svgMaxBytes), {
          bigint: true
        })
        return `${path}:${file.size}:${file.mtimeNs}`
      } catch {
        // Load reports the real error; a missing file must still change the revision.
        return `${path}:missing`
      }
    })
  )
  return stamps.join('\n')
}

async function materialize(descriptor: IconThemeDescriptor): Promise<PluginIconThemeRegistration> {
  const { PLUGIN_ICON_SVG_MAX_BYTES, isPlausiblePluginIconSvg, pluginIconThemeIconRefs } =
    await import('#shared/plugins/artifacts/plugin-icon-theme-artifact')
  const { artifact } = descriptor
  const paths = [...new Set(pluginIconThemeIconRefs(artifact))]
  const svgs: string[] = []
  const indexByPath = new Map<string, number>()
  let totalBytes = 0
  while (svgs.length < paths.length) {
    // Near the aggregate limit, read only as many full-sized icons as can still fit.
    const remaining = ICON_THEME_TOTAL_SVG_MAX_BYTES - totalBytes
    const batchSize = Math.max(1, Math.min(8, Math.floor(remaining / PLUGIN_ICON_SVG_MAX_BYTES)))
    const batch = paths.slice(svgs.length, svgs.length + batchSize)
    const reads = await Promise.allSettled(
      batch.map((path) =>
        readContainedPluginArtifactText(descriptor.rootDir, path, PLUGIN_ICON_SVG_MAX_BYTES)
      )
    )
    for (const read of reads) {
      if (read.status === 'rejected') {
        throw read.reason
      }
      const svg = read.value
      const path = paths[svgs.length]
      totalBytes += Buffer.byteLength(svg, 'utf8')
      if (totalBytes > ICON_THEME_TOTAL_SVG_MAX_BYTES) {
        throw new Error(`icon theme SVGs exceed ${ICON_THEME_TOTAL_SVG_MAX_BYTES} bytes in total`)
      }
      if (!isPlausiblePluginIconSvg(svg)) {
        throw new Error(`${path}: not a single SVG document`)
      }
      indexByPath.set(path, svgs.length)
      svgs.push(svg)
    }
  }
  const indexOf = (entries: Record<string, string>): Record<string, number> =>
    Object.fromEntries(
      Object.entries(entries).map(([key, path]) => [key, indexByPath.get(path) ?? -1])
    )
  return {
    id: descriptor.id,
    pluginKey: descriptor.pluginKey,
    label: descriptor.label,
    revision: descriptor.revision,
    svgs,
    icons: indexOf(artifact.icons),
    fileNames: indexOf(artifact.fileNames),
    fileExtensions: indexOf(artifact.fileExtensions),
    folderNames: indexOf(artifact.folderNames),
    folderNamesExpanded: indexOf(artifact.folderNamesExpanded)
  }
}
