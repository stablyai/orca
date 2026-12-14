import type { DefinitionSearchHost } from './symbol-definition-resolver'

/** Lists the direct children of `dirPath` from an in-memory `absolutePath -> content` map. */
export function listDirOf(files: Record<string, string>): DefinitionSearchHost['listDir'] {
  return async (dirPath) => {
    const names = new Map<string, boolean>()
    for (const filePath of Object.keys(files)) {
      if (filePath.startsWith(`${dirPath}/`)) {
        const [name, ...rest] = filePath.slice(dirPath.length + 1).split('/')
        names.set(name, rest.length > 0)
      }
    }
    return [...names].map(([name, isDirectory]) => ({ name, isDirectory }))
  }
}
