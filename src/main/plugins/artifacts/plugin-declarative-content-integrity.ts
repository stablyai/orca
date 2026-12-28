import { hasDeclarativePluginContributions } from '../../../shared/plugins/approval/plugin-consent-fingerprint'
import {
  PLUGIN_MANIFEST_FILENAME,
  type PluginManifest
} from '../../../shared/plugins/manifest/plugin-manifest'
import { declaredPluginPaths } from './plugin-artifact-validation'
import { hashPluginTree, type PluginTreeHashResult } from './plugin-content-hash'
import { pluginTreeHashMatches } from './plugin-content-integrity'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

/** The bytes approval of declarative points names. A dev folder binds only the manifest (which holds
 *  shortcuts and MCP servers), its recipe files and its skill folders: its worker and panels are the
 *  author's working copy, and binding them would ask for approval again on every save. */
export function hashDeclarativePluginContent(
  rootDir: string,
  manifest: PluginManifest,
  isDev: boolean,
  /** Receives each hashed file's sha256, keyed by its `/`-separated path, from the same read. */
  fileDigests?: Map<string, string>
): Promise<PluginTreeHashResult> {
  if (!isDev) {
    return hashPluginTree(rootDir, { fileDigests })
  }
  const bound = [
    PLUGIN_MANIFEST_FILENAME,
    ...manifest.contributes.vmRecipes.map(({ path }) => path)
  ]
  const lower = (path: string) => path.replaceAll('\\', '/').toLowerCase()
  return hashPluginTree(rootDir, {
    fileDigests,
    devFolder: true,
    manifestPaths: declaredPluginPaths(manifest),
    only: new Set(bound.map(lower)),
    onlyUnder: manifest.contributes.skills.map(({ path }) => lower(path))
  })
}

/** Declarative bytes execute later, so every read must still match the content identity the
 *  user reviewed rather than a cached discovery-time snapshot. `fileDigests` (optional) receives
 *  the sha256 of each verified file, so a later copy can prove it holds exactly those bytes. */
export async function verifyDeclarativePluginContent(
  plugin: ValidDiscoveredPlugin,
  fileDigests?: Map<string, string>
): Promise<void> {
  if (!hasDeclarativePluginContributions(plugin.manifest)) {
    return
  }
  if (!plugin.consentContentHash) {
    throw new Error(`plugin ${plugin.pluginKey} has no declarative consent content identity`)
  }
  const actual = await hashDeclarativePluginContent(
    plugin.rootDir,
    plugin.manifest,
    plugin.isDev,
    fileDigests
  )
  if (!actual.ok) {
    throw new Error(
      `plugin ${plugin.pluginKey} declarative content is unreadable: ${actual.error}`,
      actual.code ? { cause: { code: actual.code } } : undefined
    )
  }
  if (!pluginTreeHashMatches(actual.hash, plugin.consentContentHash)) {
    throw new Error(`plugin ${plugin.pluginKey} declarative content changed since it was reviewed`)
  }
}
