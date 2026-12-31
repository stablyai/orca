import { posix } from 'node:path'

// Shared by frame imports and worker imports so both resolve a relative specifier the same way.

/** Appended, in order, to an import target without a module extension, then tried as `<dir>/index.<ext>`. */
export const PLUGIN_MODULE_RESOLVE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mts', '.mjs']
// Why: TypeScript ESM style imports `./util.js` for `util.ts`.
const SOURCE_FOR_OUTPUT_EXTENSION: Record<string, readonly string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts']
}

const DIRECTORY_DOT_TARGET = /(?:^|\/)\.{1,2}$/

/** Files a `/`-separated import target may name, most specific first. */
export function pluginModuleCandidatePaths(target: string): string[] {
  const indexCandidates = PLUGIN_MODULE_RESOLVE_EXTENSIONS.map((each) =>
    posix.join(target, `index${each}`)
  )
  // Why: a trailing slash (or dot directory segment) names a directory, never a sibling file.
  if (target === '' || target.endsWith('/') || DIRECTORY_DOT_TARGET.test(target)) {
    return indexCandidates
  }
  const extension = posix.extname(target).toLowerCase()
  const stem = target.slice(0, target.length - extension.length)
  const hasModuleExtension = PLUGIN_MODULE_RESOLVE_EXTENSIONS.includes(extension)
  return [
    ...(extension ? [target] : []),
    ...(SOURCE_FOR_OUTPUT_EXTENSION[extension] ?? []).map((source) => stem + source),
    ...(hasModuleExtension ? [] : PLUGIN_MODULE_RESOLVE_EXTENSIONS.map((each) => target + each)),
    ...indexCandidates
  ]
}
