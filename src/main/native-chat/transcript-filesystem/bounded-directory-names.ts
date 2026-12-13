import { opendir } from 'node:fs/promises'

/** An over-budget directory never needs to cross a filesystem worker's IPC channel. */
export async function boundedDirectoryNames(path: string, limit: number, signal?: AbortSignal) {
  if (process.versions.bun) {
    const { boundedBunDirectoryTree } = await import('./bun-directory-names')
    const tree = await boundedBunDirectoryTree(path, limit, 'directory', signal)
    if (tree === undefined) {
      throw new Error('Orca needs its filesystem sidecar for bounded Vibe history reads under Bun')
    }
    return tree && [...(tree.get(0)?.keys() ?? [])]
  }
  const names: string[] = []
  for await (const entry of await opendir(path, { bufferSize: Math.min(32, limit + 1) })) {
    signal?.throwIfAborted()
    if (names.length === limit) {
      return null
    }
    names.push(entry.name)
  }
  return names
}
