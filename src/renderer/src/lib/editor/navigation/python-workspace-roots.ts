import { createTimedLruCache } from './definition-candidate-ranking'
import { joinWorktreePath, normalizePosixUnderRoot } from './import-candidate-paths'

const MAX_PY_WORKSPACE_ROOTS = 16
const MAX_PYPROJECT_BYTES = 256 * 1024

const pyWorkspaceRootsCache = createTimedLruCache<readonly string[]>(32, 30_000)
const pyWorkspaceRootsInFlight = new Map<string, Promise<readonly string[]>>()

export function clearPythonWorkspaceRootsCache(): void {
  pyWorkspaceRootsCache.clear()
  pyWorkspaceRootsInFlight.clear()
}

type DirEntry = { name: string; isDirectory: boolean }
type ListDir = (dirPath: string) => Promise<readonly DirEntry[]>

/** Parses `[tool.uv.workspace] members` globs from `pyproject.toml` into member directory names. */
export function parseUvWorkspaceMemberGlobs(pyprojectText: string): readonly string[] {
  const members: string[] = []
  let inSection = false
  let inMembers = false
  for (const rawLine of pyprojectText.split('\n')) {
    const line = stripTomlComment(rawLine).trim()
    if (!line) {
      continue
    }
    if (line.startsWith('[')) {
      if (inMembers) {
        break
      }
      inSection = line === '[tool.uv.workspace]'
      continue
    }
    if (!inSection) {
      continue
    }
    const kv = /^members\s*=\s*\[(.*)$/.exec(line)
    if (kv) {
      inMembers = true
      if (collectTomlMembers(kv[1], members)) {
        inMembers = false
      }
    } else if (inMembers) {
      if (collectTomlMembers(line, members)) {
        inMembers = false
      }
    }
    if (members.length >= MAX_PY_WORKSPACE_ROOTS) {
      break
    }
  }
  return members
}

/** Collects the quoted (or bare) entries of a members-array fragment, one line at a time; reports `]` closure. */
function collectTomlMembers(fragment: string, members: string[]): boolean {
  let inString: string | null = null
  let bare = ''
  let closed = false
  const push = (): void => {
    const entry = bare.trim().replace(/^['"]|['"]$/g, '')
    bare = ''
    if (entry) {
      members.push(entry)
    }
  }
  for (let i = 0; i < fragment.length && members.length < MAX_PY_WORKSPACE_ROOTS; i++) {
    const ch = fragment[i]
    if (inString) {
      if (ch === inString) {
        push()
        inString = null
      } else {
        bare += ch
      }
    } else if (ch === '"' || ch === "'") {
      push()
      inString = ch
    } else if (ch === '#' || ch === ']') {
      closed = ch === ']'
      break
    } else if (ch === ',') {
      push()
    } else {
      bare += ch
    }
  }
  if (inString) {
    bare = ''
  } // unterminated string: drop the fragment
  else {
    push()
  }
  return closed
}

/** Drops a `#` comment from one TOML line, honoring quoted strings. */
function stripTomlComment(line: string): string {
  let inString: string | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inString) {
      if (ch === inString) {
        inString = null
      }
    } else if (ch === '"' || ch === "'") {
      inString = ch
    } else if (ch === '#') {
      return line.slice(0, i)
    }
  }
  return line
}

/** Maps workspace member globs to ordered import roots: literal member "src" dirs plus single-star glob matches. */
export async function resolvePythonWorkspaceImportRoots(
  memberGlobs: readonly string[],
  worktreePath: string,
  listDir: ListDir
): Promise<readonly string[]> {
  const roots: string[] = []
  const seen = new Set<string>()
  const addRoot = (root: string): void => {
    const clean = normalizePosixUnderRoot(root)
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      roots.push(clean)
    }
  }
  const listDirSafe = (dirPath: string) => listDir(dirPath).catch(() => [])
  for (const rawGlob of memberGlobs.slice(0, MAX_PY_WORKSPACE_ROOTS)) {
    const glob = rawGlob
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '')
    if (!glob || glob.includes('\0')) {
      continue
    }
    const globIndex = glob.indexOf('*')
    if (globIndex === -1) {
      addRoot(`${glob}/src`)
      continue
    }
    const slashBefore = glob.lastIndexOf('/', globIndex)
    const parentDir = slashBefore === -1 ? '' : glob.slice(0, slashBefore)
    const parentAbs = parentDir ? joinWorktreePath(worktreePath, parentDir) : worktreePath
    const entries = await listDirSafe(parentAbs)
    const tail = glob.slice(slashBefore + 1)
    const starIndex = tail.indexOf('*')
    const head = tail.slice(0, starIndex)
    const tailAfter = tail.slice(starIndex + 1)
    for (const entry of entries) {
      // Match the whole star component, not just its head: `libs/*-pkg` must not take `auth-pkg` for `auth`.
      if (!entry.isDirectory || !entry.name.startsWith(head) || !entry.name.endsWith(tailAfter)) {
        continue
      }
      addRoot(`${parentDir ? `${parentDir}/` : ''}${entry.name}/src`)
      if (roots.length >= MAX_PY_WORKSPACE_ROOTS) {
        return roots
      }
    }
  }
  return roots
}

/** Loads and caches uv workspace import roots per worktree and host scope. */
export async function loadPythonWorkspaceImportRoots(
  worktreePath: string,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  listDir: ListDir | undefined,
  cacheScopeKey = 'local'
): Promise<readonly string[]> {
  if (!listDir) {
    return []
  }
  const key = `${cacheScopeKey}\0${worktreePath}`
  const cached = pyWorkspaceRootsCache.get(key)
  if (cached) {
    return cached
  }
  const inFlight = pyWorkspaceRootsInFlight.get(key)
  if (inFlight) {
    return inFlight
  }
  const promise = (async () => {
    try {
      const data = await readFile(joinWorktreePath(worktreePath, 'pyproject.toml'))
      const roots =
        data && !data.isBinary && data.content.length <= MAX_PYPROJECT_BYTES
          ? await resolvePythonWorkspaceImportRoots(
              parseUvWorkspaceMemberGlobs(data.content),
              worktreePath,
              listDir
            )
          : []
      pyWorkspaceRootsCache.set(key, roots)
      return roots
    } catch (error) {
      // Negative-cache ENOENT so repos without pyproject.toml do not hit disk on every hover.
      const msg = error instanceof Error ? error.message : String(error)
      if (/ENOENT|no such file|not found/i.test(msg)) {
        pyWorkspaceRootsCache.set(key, [])
      }
      return []
    } finally {
      pyWorkspaceRootsInFlight.delete(key)
    }
  })()
  pyWorkspaceRootsInFlight.set(key, promise)
  return promise
}
