import { isPosixAbsolutePath } from '../../../../../../shared/file-access/cross-platform-path'

export function splitPathForDisplay(
  path: string,
  pathFlavor: 'posix' | 'windows' = isPosixAbsolutePath(path) ? 'posix' : 'windows'
): { prefix: string; fileName: string } {
  const slash = path.lastIndexOf('/')
  const separatorIndex = pathFlavor === 'posix' ? slash : Math.max(slash, path.lastIndexOf('\\'))
  if (separatorIndex < 0) {
    return { prefix: '', fileName: path }
  }
  return {
    prefix: path.slice(0, separatorIndex + 1),
    fileName: path.slice(separatorIndex + 1)
  }
}
