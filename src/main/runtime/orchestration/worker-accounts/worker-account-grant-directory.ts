import { lstat, mkdir } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

/** The user-data root belongs to the runtime. Entries below it must be private real directories. */
export async function checkGrantDirectory(
  userDataPath: string,
  directory: string,
  create = false
): Promise<void> {
  const relativeDirectory = relative(userDataPath, directory)
  const components = relativeDirectory.split(sep)
  if (
    isAbsolute(relativeDirectory) ||
    components.some((component) => !component || component === '..')
  ) {
    throw new Error('Invalid worker account grant directory.')
  }
  let parent = userDataPath
  for (const component of components) {
    parent = join(parent, component)
    if (create) {
      await mkdir(parent, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') {
          throw error
        }
      })
    }
    const stats = await lstat(parent)
    if (
      !stats.isDirectory() ||
      (process.getuid && (stats.uid !== process.getuid() || (stats.mode & 0o077) !== 0))
    ) {
      throw new Error('The worker account grant directory is not private.')
    }
  }
}
