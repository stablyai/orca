import { access, constants, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'

export async function findProjectToolConfig(
  directory: string,
  names: string[]
): Promise<string | undefined> {
  const candidates = await Promise.all(
    names.map(async (name) => {
      const path = join(directory, name)
      const entry = await stat(path).catch(() => undefined)
      return entry?.isFile() ? path : undefined
    })
  )
  return candidates.find((path) => path !== undefined)
}

export async function findProjectToolBinary(
  name: string,
  directories: string[]
): Promise<string | undefined> {
  const filename = process.platform === 'win32' ? `${name}.cmd` : name
  for (const directory of directories) {
    const path = join(directory, 'node_modules', '.bin', filename)
    const entry = await stat(path).catch(() => undefined)
    if (
      entry?.isFile() &&
      (await access(path, constants.X_OK).then(
        () => true,
        () => false
      ))
    ) {
      return path
    }
  }
  return undefined
}

export function projectToolDirectories(root: string, filePath: string): string[] {
  const directories: string[] = []
  for (
    let directory = dirname(filePath);
    isPathInsideOrEqual(root, directory);
    directory = dirname(directory)
  ) {
    directories.push(directory)
    if (directory === root || directory === dirname(directory)) {
      break
    }
  }
  return directories
}
