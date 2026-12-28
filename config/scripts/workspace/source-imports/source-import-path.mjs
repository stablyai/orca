import path from 'node:path'

// `#shared/*` is declared in package.json `imports`; the renderer aliases come from its tsconfig.
export const SOURCE_IMPORT_ALIASES = [
  ['#shared/', 'src/shared/'],
  ['@renderer/', 'src/renderer/src/'],
  ['@/', 'src/renderer/src/']
]

/** Repo-relative path a source import names, extension as written; null for a package. */
export function sourceImportPath(file, specifier) {
  if (specifier.startsWith('.')) {
    return path.posix.join(path.posix.dirname(file), specifier)
  }
  const alias = SOURCE_IMPORT_ALIASES.find(([prefix]) => specifier.startsWith(prefix))
  return alias ? path.posix.join(alias[1], specifier.slice(alias[0].length)) : null
}
