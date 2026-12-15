import { createTimedLruCache } from './definition-candidate-ranking'
import { joinWorktreePath, normalizePosixUnderRoot } from './import-candidate-paths'

/** Extra import roots for Python absolute imports in a workspace checkout (uv workspace members, editable-install
 * `.pth` paths, and a bounded `**\/src` fallback), relative to the worktree root. */
export type PythonRootsHost = {
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
  listDir?: (dirPath: string) => Promise<readonly { name: string; isDirectory: boolean }[]>
}

const MAX_ROOTS = 16
const MAX_PYPROJECT_BYTES = 256 * 1024
const MAX_MEMBER_PATTERNS = 64
const MAX_GLOB_DIRS = 16
const MAX_PTH_FILES = 16
const MAX_PTH_BYTES = 64 * 1024
const MAX_WALK_DIRS = 160
const MAX_WALK_DEPTH = 3
const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'dist', 'build', 'venv', 'env'])

const rootsCache = createTimedLruCache<readonly string[]>(32, 30_000)
const rootsInFlight = new Map<string, Promise<readonly string[]>>()

export function clearPythonImportRootsCache(): void {
  rootsCache.clear()
  rootsInFlight.clear()
}

/** Structural TOML text with comments removed and every string literal replaced by a `"S<n>"` marker that maps into
 * `strings` (multiline strings keep their newlines outside the marker); section headers and keys stay in place. */
function scanToml(text: string): { structure: string; strings: string[] } {
  let structure = ''
  const strings: string[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '"' || ch === "'") {
      const triple = text.startsWith(ch.repeat(3), i)
      const delim = triple ? ch.repeat(3) : ch
      i += delim.length
      let value = ''
      let newlines = ''
      while (i < text.length) {
        if (ch === '"' && text[i] === '\\') {
          value += text[i]! + (text[i + 1] ?? '')
          i += 2
          continue
        }
        if (text.startsWith(delim, i)) {
          if (!triple) {
            i += delim.length
            break
          }
          // A multiline string may end with one or two content quotes right before the closing run.
          let runEnd = i
          while (runEnd < text.length && text[runEnd] === ch) {
            runEnd++
          }
          value += ch.repeat(runEnd - i - 3)
          i = runEnd
          break
        }
        if (text[i] === '\n') {
          newlines += '\n'
        }
        value += text[i]!
        i++
      }
      const index = strings.push(value) - 1
      structure += `"S${index}"${newlines}`
      continue
    }
    if (ch === '#') {
      while (i < text.length && text[i] !== '\n') {
        i++
      }
      continue
    }
    structure += ch
    i++
  }
  return { structure, strings }
}

/** `[tool.uv.workspace] members = [...]` of a pyproject.toml, as written (globs included). */
export function parsePyprojectWorkspaceMembers(toml: string): string[] {
  const { structure, strings } = scanToml(toml)
  const header = /^[ \t]*\[tool\.uv\.workspace\][ \t]*$/m.exec(structure)
  if (!header) {
    return []
  }
  const after = structure.slice(header.index + header[0].length)
  const nextSection = /\n[ \t]*\[/.exec(after)
  const section = nextSection ? after.slice(0, nextSection.index) : after
  const members = /\bmembers\s*=\s*\[([\s\S]*?)\]/.exec(section)
  if (!members) {
    return []
  }
  const list: string[] = []
  for (const match of members[1].matchAll(/"S(\d+)"/g)) {
    const value = (strings[Number(match[1])] ?? '').trim()
    if (value) {
      list.push(value)
    }
    if (list.length >= MAX_MEMBER_PATTERNS) {
      break
    }
  }
  return list
}

function rootAdder(roots: Set<string>): (raw: string | null) => void {
  return (raw) => {
    if (raw === null || roots.size >= MAX_ROOTS) {
      return
    }
    const clean = normalizePosixUnderRoot(raw, { allowRoot: true })
    if (clean === null) {
      return
    }
    if (clean === '' || clean === 'src') {
      return // already the default candidates
    }
    roots.add(clean)
  }
}

async function addWorkspaceMemberRoots(
  worktreePath: string,
  patterns: readonly string[],
  host: PythonRootsHost,
  add: (raw: string | null) => void
): Promise<void> {
  for (const pattern of patterns) {
    const clean = pattern.replace(/\\/g, '/').replace(/\/+$/, '')
    if (!clean) {
      continue
    }
    if (!/[*?[\]]/.test(clean)) {
      add(clean)
      add(`${clean}/src`)
      continue
    }
    const glob = /^(.*)\/\*$/.exec(clean)
    if (!glob || !host.listDir) {
      continue // only a trailing /* is expanded here; the bounded fallback covers the rest
    }
    const base = normalizePosixUnderRoot(glob[1] ?? '', { allowRoot: true })
    if (base === null) {
      continue
    }
    const entries = await host.listDir(joinWorktreePath(worktreePath, base)).catch(() => null)
    if (!entries) {
      continue
    }
    for (const entry of entries.filter((item) => item.isDirectory).slice(0, MAX_GLOB_DIRS)) {
      const member = base ? `${base}/${entry.name}` : entry.name
      add(member)
      add(`${member}/src`)
    }
  }
}

async function addPthRoots(
  worktreePath: string,
  host: PythonRootsHost,
  add: (raw: string | null) => void
): Promise<void> {
  if (!host.listDir) {
    return
  }
  const sitePackages: string[] = []
  const venvLib = await host.listDir(joinWorktreePath(worktreePath, '.venv/lib')).catch(() => null)
  for (const entry of venvLib ?? []) {
    if (entry.isDirectory && entry.name.startsWith('python')) {
      sitePackages.push(`.venv/lib/${entry.name}/site-packages`)
    }
  }
  sitePackages.push('.venv/Lib/site-packages')
  const root = worktreePath.replace(/\\/g, '/').replace(/\/+$/, '')
  let filesRead = 0
  for (const dir of sitePackages) {
    const entries = await host.listDir(joinWorktreePath(worktreePath, dir)).catch(() => null)
    for (const entry of entries ?? []) {
      if (entry.isDirectory || !entry.name.endsWith('.pth') || filesRead >= MAX_PTH_FILES) {
        continue
      }
      filesRead++
      const file = await host
        .readFile(joinWorktreePath(worktreePath, `${dir}/${entry.name}`))
        .catch(() => null)
      if (!file || file.isBinary || file.content.length > MAX_PTH_BYTES) {
        continue
      }
      for (const rawLine of file.content.split(/\r?\n/).slice(0, 64)) {
        const line = rawLine.trim()
        if (!line || line.startsWith('#') || line.startsWith('import ')) {
          continue
        }
        const slashed = line.replace(/\\/g, '/').replace(/\/+$/, '')
        if (slashed === root) {
          continue
        }
        if (slashed.startsWith(`${root}/`)) {
          add(slashed.slice(root.length + 1))
        } else if (/^\/|^[A-Za-z]:\//.test(slashed)) {
          continue // an editable install of this checkout: any other absolute path is outside the worktree
        } else {
          // Relative entries are relative to the directory holding the .pth file (site-packages), as Python reads them.
          add(`${dir}/${slashed}`)
        }
      }
    }
  }
}

/** Bounded walk for a checkout with no workspace file or venv yet: every `src` directory up to depth 3. */
async function addFallbackSrcRoots(
  worktreePath: string,
  listDir: NonNullable<PythonRootsHost['listDir']>,
  add: (raw: string | null) => void
): Promise<void> {
  const queue: { rel: string; depth: number }[] = [{ rel: '', depth: 0 }]
  const root = worktreePath.replace(/[\\/]+$/, '')
  let visited = 0
  while (queue.length > 0 && visited < MAX_WALK_DIRS) {
    const { rel, depth } = queue.shift()!
    visited++
    const entries = await listDir(rel ? joinWorktreePath(worktreePath, rel) : root).catch(
      () => null
    )
    for (const entry of entries ?? []) {
      if (!entry.isDirectory || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) {
        continue
      }
      const child = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.name === 'src') {
        add(child)
        continue
      }
      if (depth + 1 < MAX_WALK_DEPTH) {
        queue.push({ rel: child, depth: depth + 1 })
      }
    }
  }
}

async function loadPythonImportRoots(
  worktreePath: string,
  host: PythonRootsHost
): Promise<readonly string[]> {
  const roots = new Set<string>()
  const add = rootAdder(roots)
  const pyproject = await host
    .readFile(joinWorktreePath(worktreePath, 'pyproject.toml'))
    .catch(() => null)
  if (pyproject && !pyproject.isBinary && pyproject.content.length <= MAX_PYPROJECT_BYTES) {
    const members = parsePyprojectWorkspaceMembers(pyproject.content)
    if (members.length > 0) {
      await addWorkspaceMemberRoots(worktreePath, members, host, add)
    }
  }
  if (roots.size === 0) {
    await addPthRoots(worktreePath, host, add)
  }
  if (roots.size === 0 && host.listDir) {
    await addFallbackSrcRoots(worktreePath, host.listDir, add)
  }
  return [...roots]
}

/** Extra Python import roots of the worktree (cached per worktree and host scope). */
export async function discoverPythonImportRoots(
  worktreePath: string,
  host: PythonRootsHost,
  cacheScopeKey = 'local'
): Promise<readonly string[]> {
  const key = `${cacheScopeKey}\0${worktreePath}`
  const cached = rootsCache.get(key)
  if (cached) {
    return cached
  }
  const inFlight = rootsInFlight.get(key)
  if (inFlight) {
    return inFlight
  }
  const promise = (async () => {
    try {
      const roots = await loadPythonImportRoots(worktreePath, host)
      rootsCache.set(key, roots)
      return roots
    } catch {
      return []
    } finally {
      rootsInFlight.delete(key)
    }
  })()
  rootsInFlight.set(key, promise)
  return promise
}
