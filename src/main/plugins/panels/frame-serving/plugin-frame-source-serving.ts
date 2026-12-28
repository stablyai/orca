import { realpath } from 'node:fs/promises'
import { posix, resolve } from 'node:path'
import { resolveContainedPluginArtifact } from '../../artifacts/plugin-contained-artifact'
import { findVerifiedPluginPath, type PluginFrameFileDigests } from './plugin-frame-integrity'
import type { PluginFileAliasResolver, PluginFileExists } from './plugin-frame-module-resolution'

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

/** For a verified tree only: maps an alternate spelling to its verified listed path, or null. */
export function pluginAliasPathIn(
  rootDir: string,
  digests: PluginFrameFileDigests
): PluginFileAliasResolver | undefined {
  if (digests === null) {
    return undefined
  }
  let rootReal: Promise<string> | undefined
  const getRootReal = (): Promise<string> => (rootReal ??= realpath(resolve(rootDir)))
  return (relativePath) => findVerifiedPluginPath(rootDir, digests, relativePath, getRootReal)
}

/** Marks the request for a `.ts` frame entry's module; the same path without it is its page. */
export const PLUGIN_SOURCE_MODULE_QUERY = 'orca-module'

/** The page Orca serves for a `.tsx`/`.ts` frame entry: it only loads that entry as a module. */
export function pluginSourceModuleDocumentBody(relativePath: string): string {
  const src = `./${encodeURIComponent(posix.basename(relativePath))}?${PLUGIN_SOURCE_MODULE_QUERY}`
  return `<div id="root"></div>\n<script type="module" src="${src}"></script>\n`
}
