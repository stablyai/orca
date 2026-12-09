import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { temporaryArchiveDirectory } from './native-chat-temporary-archive-files'

export async function temporaryFlatObjectViews(
  parent: string,
  sources: readonly string[]
): Promise<string[]> {
  await temporaryArchiveDirectory(parent)
  const result: string[] = []
  for (const [index, source] of sources.entries()) {
    const view = join(parent, String(index))
    await temporaryArchiveDirectory(view)
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (entry.name !== 'pack' && !/^[0-9a-f]{2}$/.test(entry.name)) {
        continue
      }
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        throw new Error('Git object source is not a plain directory')
      }
      await symlink(
        join(source, entry.name),
        join(view, entry.name),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
    }
    // Keep every supplier visible to the existing reverse-dependency census.
    const metadata = join(view, '.git')
    await mkdir(join(metadata, 'objects', 'info'), { recursive: true, mode: 0o700 })
    await writeFile(join(metadata, 'HEAD'), 'ref: refs/heads/object-view\n', { mode: 0o600 })
    await writeFile(
      join(metadata, 'objects', 'info', 'alternates'),
      `${source.split(sep).join('/')}\n`,
      { mode: 0o600 }
    )
    result.push(view)
  }
  return result
}
