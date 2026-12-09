import { lstat, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'

export function isPnpmStoreVersion(path: string, names: ReadonlySet<string>): boolean {
  return (
    /^v\d+$/.test(basename(path)) &&
    names.has('files') &&
    (names.has('index') || names.has('index.db'))
  )
}

export async function prepareChatDependencyStore(stateDirectory: string): Promise<string> {
  const root = join(stateDirectory, 'agent-dependency-cache')
  const store = join(root, 'pnpm')
  for (const path of [root, store]) {
    await mkdir(path, { recursive: true, mode: 0o700 })
    if (!(await lstat(path)).isDirectory()) {
      throw new Error('Dependency storage must be a directory, not a symlink')
    }
  }
  return store
}
