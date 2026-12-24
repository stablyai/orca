import { posix } from 'node:path'
import {
  PLUGIN_MODULE_RESOLVE_EXTENSIONS,
  pluginModuleCandidatePaths
} from '../../source-loading/plugin-module-candidate-paths'

export type PluginModuleSpecifierResolution =
  | { kind: 'keep' }
  | { kind: 'rewrite'; specifier: string }
  | { kind: 'refuse'; reason: string }

/** Whether a plugin-relative `/`-separated path names a file of the plugin. */
export type PluginFileExists = (relativePath: string) => Promise<boolean>

/** Maps an alternate spelling to the verified plugin-relative path on disk, or null. */
export type PluginFileAliasResolver = (relativePath: string) => Promise<string | null>

const isOrcaSpecifier = (specifier: string): boolean =>
  specifier === 'orca' || specifier.startsWith('orca/')

// Why kept: URLs are not bare names; the guest CSP decides whether they load.
const isUrlSpecifier = (specifier: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(specifier)

function relativeSpecifier(fromPath: string, toPath: string): string {
  const relative = posix.relative(posix.dirname(fromPath), toPath)
  const specifier = relative.startsWith('../') ? relative : `./${relative}`
  return specifier.split('/').map(encodeURIComponent).join('/')
}

function pluginModuleSpecifierTarget(
  fromPath: string,
  specifier: string
):
  | Exclude<PluginModuleSpecifierResolution, { kind: 'rewrite' }>
  | {
      kind: 'find'
      candidates: string[]
      resolved: (path: string | undefined) => PluginModuleSpecifierResolution
    } {
  if (isOrcaSpecifier(specifier) || isUrlSpecifier(specifier)) {
    return { kind: 'keep' }
  }
  if (!specifier.startsWith('./') && !specifier.startsWith('../') && !specifier.startsWith('/')) {
    return {
      kind: 'refuse',
      reason: `cannot import "${specifier}": plugins load without a bundler, so only "orca" and relative files can be imported. Copy the package's ESM files into the plugin and import them by a relative path.`
    }
  }
  const [pathPart] = specifier.split(/[?#]/, 1)
  const suffix = specifier.slice(pathPart.length)
  let decoded: string
  try {
    decoded = decodeURIComponent(pathPart)
  } catch {
    return { kind: 'refuse', reason: `cannot import "${specifier}": malformed escape` }
  }
  const target = decoded.startsWith('/')
    ? posix.normalize(decoded.slice(1))
    : posix.join(posix.dirname(fromPath), decoded)
  if (target === '..' || target.startsWith('../')) {
    return { kind: 'refuse', reason: `cannot import "${specifier}": it is outside the plugin` }
  }
  const candidates = pluginModuleCandidatePaths(
    /(?:^|\/)\.{1,2}$/.test(decoded) ? `${target}/` : target
  )
  return {
    kind: 'find',
    candidates,
    resolved: (path) =>
      path === undefined
        ? {
            kind: 'refuse',
            reason: `cannot import "${specifier}": no such file in the plugin (tried ${PLUGIN_MODULE_RESOLVE_EXTENSIONS.join(', ')} and index files)`
          }
        : { kind: 'rewrite', specifier: relativeSpecifier(fromPath, path) + suffix }
  }
}

/**
 * Maps one import of `fromPath` to an exact plugin file. `orca` and URLs are left for the import
 * map and CSP; any other bare name is refused, because there is no bundler to provide it.
 */
export async function resolvePluginModuleSpecifier(
  fromPath: string,
  specifier: string,
  exists: PluginFileExists,
  resolveAlias?: PluginFileAliasResolver
): Promise<PluginModuleSpecifierResolution> {
  const target = pluginModuleSpecifierTarget(fromPath, specifier)
  if (target.kind !== 'find') {
    return target
  }
  // Why two passes: an alias of an earlier candidate must not displace a listed name.
  for (const candidate of target.candidates) {
    if (await exists(candidate)) {
      return target.resolved(candidate)
    }
  }
  if (resolveAlias) {
    for (const candidate of target.candidates) {
      const resolved = await resolveAlias(candidate)
      if (resolved !== null) {
        return target.resolved(resolved)
      }
    }
  }
  return target.resolved(undefined)
}

export function resolvePluginModuleSpecifierSync(
  fromPath: string,
  specifier: string,
  exists: (relativePath: string) => boolean
): PluginModuleSpecifierResolution {
  const target = pluginModuleSpecifierTarget(fromPath, specifier)
  if (target.kind !== 'find') {
    return target
  }
  for (const candidate of target.candidates) {
    if (exists(candidate)) {
      return target.resolved(candidate)
    }
  }
  return target.resolved(undefined)
}
