import { join, resolve } from 'node:path'
import {
  temporaryObjectDirectories,
  type TemporaryStorageGit
} from './native-chat-temporary-archive-git'

export async function temporaryRepositoryObjectSources(
  paths: readonly string[],
  git: TemporaryStorageGit
): Promise<{ objects: string[]; repositories: string[] }> {
  const objects = new Set<string>()
  const repositories: string[] = []
  for (const path of [...new Set(paths)].slice(0, 32)) {
    try {
      const common = resolve(path, (await git(path, ['rev-parse', '--git-common-dir'])).trim())
      for (const root of await temporaryObjectDirectories(join(common, 'objects'))) {
        objects.add(root)
      }
      repositories.push(path)
    } catch {
      /* The independent verifier rejects unavailable history. */
    }
  }
  if (objects.size > 1024) {
    throw new Error('Too many published Git object stores')
  }
  return { objects: [...objects], repositories }
}
