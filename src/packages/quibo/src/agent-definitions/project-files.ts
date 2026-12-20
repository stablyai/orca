import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'

export const MAX_FILE_BYTES = 256 * 1024
const MAX_MATCHES = 200
export const SECRET_FILE =
  /^(?:\.env.*|settings\.local\.json|workspace\.local\.json|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\.(?:pem|key|p12|pfx|keystore|jks))$/i

/** Injected so a remote project can be read on its own host. */
export type ProjectFileSystem = {
  list(path: string): Promise<string[]>
  realPath(path: string): Promise<string>
  stat(path: string): Promise<{ isFile: boolean; size: number }>
  read(path: string): Promise<string>
}

export const localFileSystem: ProjectFileSystem = {
  list: (path) => readdir(path),
  realPath: (path) => realpath(path),
  stat: async (path) => {
    const info = await stat(path)
    return { isFile: info.isFile(), size: info.size }
  },
  read: (path) => readFile(path, 'utf8')
}

export type ProjectFile =
  | { path: string; content: string; problem?: never }
  | { path: string; problem: string; content?: never }

export function isInside(root: string, path: string): boolean {
  const rest = relative(root, path)
  return rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)
}

function segmentMatcher(segment: string): RegExp {
  const source = segment
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${source}$`)
}

/** `*` matches within one segment; absolute, `~` and `..` patterns match nothing. */
async function expand(fs: ProjectFileSystem, root: string, pattern: string): Promise<string[]> {
  const segments = pattern.split(/[\\/]/).filter((segment) => segment !== '.' && segment !== '')
  if (isAbsolute(pattern) || segments.includes('..') || segments[0]?.startsWith('~')) {
    return []
  }
  let found = ['']
  for (const segment of segments) {
    const next: string[] = []
    for (const parent of found) {
      if (!segment.includes('*')) {
        next.push(parent ? `${parent}/${segment}` : segment)
        continue
      }
      const directory = join(root, parent)
      try {
        // Checked before listing, so a linked directory outside the root is never enumerated.
        if (parent && !isInside(root, await fs.realPath(directory))) {
          continue
        }
        const matcher = segmentMatcher(segment)
        for (const name of (await fs.list(directory)).sort()) {
          if (matcher.test(name)) {
            next.push(parent ? `${parent}/${name}` : name)
          }
        }
      } catch {
        // A missing directory simply matches nothing.
      }
    }
    found = next.slice(0, MAX_MATCHES)
  }
  return found
}

export async function matchProjectPaths(
  fs: ProjectFileSystem,
  root: string,
  patterns: readonly string[]
): Promise<string[]> {
  const realRoot = await fs.realPath(root)
  const paths = new Set<string>()
  for (const pattern of patterns) {
    for (const path of await expand(fs, realRoot, pattern)) {
      paths.add(path)
    }
  }
  return [...paths].slice(0, MAX_MATCHES)
}

export async function readProjectFiles(
  fs: ProjectFileSystem,
  root: string,
  patterns: readonly string[],
  extensions: readonly string[]
): Promise<ProjectFile[]> {
  const realRoot = await fs.realPath(root)
  const files: ProjectFile[] = []
  for (const path of await matchProjectPaths(fs, realRoot, patterns)) {
    let target: string
    try {
      target = await fs.realPath(join(realRoot, path))
    } catch {
      continue
    }
    // Both names are checked: a harmless link name can point at a secret file.
    const names = [basename(path), basename(target)]
    if (!isInside(realRoot, target)) {
      files.push({ path, problem: 'Skipped: points outside the project' })
    } else if (
      names.some((name) => SECRET_FILE.test(name)) ||
      !names.every((name) => extensions.some((ending) => name.toLowerCase().endsWith(ending)))
    ) {
      files.push({ path, problem: 'Skipped: this kind of file is never read' })
    } else {
      try {
        const info = await fs.stat(target)
        if (!info.isFile) {
          continue
        }
        files.push(
          info.size > MAX_FILE_BYTES
            ? { path, problem: 'Skipped: file is too large' }
            : { path, content: await fs.read(target) }
        )
      } catch {
        files.push({ path, problem: 'Cannot read this file' })
      }
    }
  }
  return files
}
