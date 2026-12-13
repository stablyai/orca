import { posix } from 'node:path'
import { resolveContainedPluginArtifact } from '../../artifacts/plugin-contained-artifact'
import { findVerifiedPluginPath, type PluginFrameFileDigests } from './plugin-frame-integrity'
import type { PluginFileExists } from './plugin-frame-module-resolution'

/** Imports resolve against the verified file list; a mutable dev tree has none, so ask the disk. */
export function pluginFileExistsIn(
  rootDir: string,
  digests: PluginFrameFileDigests
): PluginFileExists {
  if (digests !== null) {
    return async (relativePath) => digests.has(relativePath)
  }
  return async (relativePath) =>
    resolveContainedPluginArtifact(rootDir, relativePath).then(
      () => true,
      () => false
    )
}

/** For a verified tree only: whether the disk opens a listed file under this other spelling. */
export function pluginAliasExistsIn(
  rootDir: string,
  digests: PluginFrameFileDigests
): PluginFileExists | undefined {
  if (digests === null) {
    return undefined
  }
  return async (relativePath) =>
    (await findVerifiedPluginPath(rootDir, digests, relativePath)) !== null
}

/** Marks the request for a `.ts` frame entry's module; the same path without it is its page. */
export const PLUGIN_SOURCE_MODULE_QUERY = 'orca-module'

/** The page Orca serves for a `.tsx`/`.ts` frame entry: it only loads that entry as a module. */
export function pluginSourceModuleDocumentBody(relativePath: string): string {
  const src = `./${encodeURIComponent(posix.basename(relativePath))}?${PLUGIN_SOURCE_MODULE_QUERY}`
  return `<div id="root"></div>\n<script type="module" src="${src}"></script>\n`
}
