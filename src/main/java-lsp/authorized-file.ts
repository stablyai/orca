import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep, dirname, join, normalize } from 'node:path'

export async function isAuthorizedJavaFile(root: string, file: string): Promise<boolean> {
  if (!root || typeof file !== 'string' || !isAbsolute(file) || !file.endsWith('.java')) {
    return false
  }
  if (process.platform === 'win32') {
    if (!/^[A-Za-z]:[\\/]/.test(file) || file.slice(2).includes(':')) {
      return false
    }
    file = normalize(file)
    root = normalize(root)
  }
  const rel = relative(root, file)
  if (!rel || isAbsolute(rel) || rel.startsWith(`..${sep}`)) {
    return false
  }
  if (rel.toLowerCase().split(sep).includes('.git')) {
    return false
  }
  try {
    const actual = await realpath(file)
    const canonical = process.platform === 'win32' ? relative(file, actual) === '' : actual === file
    if (!canonical || !(await stat(file)).isFile()) {
      return false
    }
    for (let dir = dirname(file); relative(root, dir) !== ''; dir = dirname(dir)) {
      if (dirname(dir) === dir) {
        return false
      }
      try {
        await lstat(join(dir, '.git'))
        return false
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          return false
        }
      }
    }
    return true
  } catch {
    // Deletion and rename can race the debounced editor update.
    return false
  }
}
