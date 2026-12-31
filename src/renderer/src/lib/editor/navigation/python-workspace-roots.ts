import { errorMessage } from '#shared/errors/error-message'
import { createTimedLruCache } from './definition-candidate-ranking'
import { joinWorktreePath, normalizePosixUnderRoot } from './import-candidate-paths'

type UvWorkspaceConfig = {
  members: string[]
  exclude: string[]
}

type DirectoryEntry = {
  name: string
  isDirectory: boolean
}

type DirLister = (dirPath: string) => Promise<readonly DirectoryEntry[]>

type GlobPattern = {
  parentDir: string
  prefix: string
  suffix: string
  tail: string
}

const MAX_PYPROJECT_BYTES = 256 * 1024
const MAX_WORKSPACE_PATTERNS = 32
const MAX_WORKSPACE_MEMBERS = 32
const MAX_WORKSPACE_ROOTS = 64
const MAX_GLOB_PARENTS = 16
const SKIPPED_GLOB_DIRS = new Set(['node_modules', '__pycache__'])
const ENOENT_PATTERN = /ENOENT|no such file|not found/i

// Matches multiline strings, single-line strings, and `#` comments in one linear pass (disjoint branches).
const TOML_NOISE =
  /"""(?:\\[\s\S]|[^\\])*?"""(?:"{0,2})|'''[\s\S]*?'''(?:'{0,2})|"(?:\\[\s\S]|[^"\\\n])*"|'[^'\n]*'|#[^\r\n]*/g
const TOML_SECTION_HEADER = /^\s*\[([^[\]\n]+)\]\s*$/
const TOML_ARRAY_TABLE_HEADER = /^\s*\[\[/
const TOML_ARRAY_STRING = /"((?:\\[\s\S]|[^"\\\n])*)"|'([^'\n]*)'/g

const workspaceRootsCache = createTimedLruCache<readonly string[]>(32, 30_000)
const inFlightLoads = new Map<string, Promise<readonly string[]>>()
let cacheEpoch = 0

export function clearPythonWorkspaceRootsCache(): void {
  cacheEpoch += 1
  workspaceRootsCache.clear()
  inFlightLoads.clear()
}

function stripTomlCommentsAndMultilineStrings(tomlText: string): string {
  return tomlText.replace(TOML_NOISE, (match) => {
    if (match.startsWith('#')) {
      return ''
    }
    if (match.startsWith('"""') || match.startsWith("'''")) {
      return match.replace(/[^\n]/g, ' ')
    }
    return match
  })
}

function normalizeDottedName(raw: string): string {
  return raw
    .split('.')
    .map((segment) => segment.trim())
    .join('.')
}

function findMatchingDelimiter(
  text: string,
  openIndex: number,
  open: string,
  close: string
): number {
  let depth = 0
  let quote: '"' | "'" | null = null
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 1
      } else if (ch === quote || ch === '\n') {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === open) {
      depth += 1
    } else if (ch === close) {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

function extractTomlStringArray(arrayBody: string, target: string[]): void {
  for (const match of arrayBody.matchAll(TOML_ARRAY_STRING)) {
    if (target.length >= MAX_WORKSPACE_PATTERNS) {
      break
    }
    const raw = match[1] === undefined ? match[2] : match[1].replace(/\\([\s\S])/g, '$1')
    if (raw) {
      target.push(raw)
    }
  }
}

function extractKeyArray(body: string, keyPattern: RegExp, target: string[]): void {
  for (const match of body.matchAll(keyPattern)) {
    const openIdx = match.index + match[0].length - 1
    const closeIdx = findMatchingDelimiter(body, openIdx, '[', ']')
    if (closeIdx !== -1) {
      extractTomlStringArray(body.slice(openIdx + 1, closeIdx), target)
    }
  }
}

function parseUvWorkspaceConfig(tomlText: string): UvWorkspaceConfig {
  const clean = stripTomlCommentsAndMultilineStrings(tomlText)
  const config: UvWorkspaceConfig = { members: [], exclude: [] }
  const sectionBodies = new Map<string, string[]>()
  let section = ''
  for (const line of clean.split('\n')) {
    if (TOML_ARRAY_TABLE_HEADER.test(line)) {
      section = ''
      continue
    }
    const header = TOML_SECTION_HEADER.exec(line)
    if (header) {
      section = normalizeDottedName(header[1])
      continue
    }
    if (section === 'tool.uv.workspace' || section === 'tool.uv') {
      const bucket = sectionBodies.get(section) ?? []
      bucket.push(line)
      sectionBodies.set(section, bucket)
    }
  }

  const workspaceBody = sectionBodies.get('tool.uv.workspace')?.join('\n')
  if (workspaceBody) {
    extractKeyArray(workspaceBody, /^\s*members\s*=\s*\[/gm, config.members)
    extractKeyArray(workspaceBody, /^\s*exclude\s*=\s*\[/gm, config.exclude)
  }

  const uvBody = sectionBodies.get('tool.uv')?.join('\n')
  if (uvBody) {
    extractKeyArray(uvBody, /^\s*workspace\s*\.\s*members\s*=\s*\[/gm, config.members)
    extractKeyArray(uvBody, /^\s*workspace\s*\.\s*exclude\s*=\s*\[/gm, config.exclude)
    for (const match of uvBody.matchAll(/^\s*workspace\s*=\s*\{/gm)) {
      const openIdx = match.index + match[0].length - 1
      const closeIdx = findMatchingDelimiter(uvBody, openIdx, '{', '}')
      if (closeIdx !== -1) {
        const inlineBody = uvBody.slice(openIdx + 1, closeIdx)
        extractKeyArray(inlineBody, /(?:^|,)\s*members\s*=\s*\[/g, config.members)
        extractKeyArray(inlineBody, /(?:^|,)\s*exclude\s*=\s*\[/g, config.exclude)
      }
    }
  }
  return config
}

function normalizeWorkspacePattern(raw: string): string | null {
  const cleaned = raw.trim().replace(/\\/g, '/')
  if (!cleaned || cleaned.includes('\0') || cleaned.startsWith('/')) {
    return null
  }
  if (/^[a-zA-Z]:/.test(cleaned)) {
    return null
  }
  const segments: string[] = []
  let starSegments = 0
  for (const part of cleaned.split('/')) {
    if (!part || part === '.') {
      continue
    }
    if (part === '..' || part.includes('**')) {
      return null
    }
    if (part.includes('*')) {
      starSegments += 1
      if (starSegments > 1 || part.indexOf('*') !== part.lastIndexOf('*')) {
        return null
      }
    }
    segments.push(part)
  }
  return segments.length > 0 ? segments.join('/') : null
}

function parseGlobPattern(pattern: string): GlobPattern | null {
  const parts = pattern.split('/')
  const starIdx = parts.findIndex((part) => part.includes('*'))
  if (starIdx === -1) {
    return null
  }
  const starSegment = parts[starIdx]
  const starPos = starSegment.indexOf('*')
  return {
    parentDir: parts.slice(0, starIdx).join('/'),
    prefix: starSegment.slice(0, starPos),
    suffix: starSegment.slice(starPos + 1),
    tail: parts.slice(starIdx + 1).join('/')
  }
}

function matchesSegmentPattern(name: string, pattern: string): boolean {
  const starPos = pattern.indexOf('*')
  if (starPos === -1) {
    return name === pattern
  }
  const prefix = pattern.slice(0, starPos)
  const suffix = pattern.slice(starPos + 1)
  if (name.length < prefix.length + suffix.length) {
    return false
  }
  return name.startsWith(prefix) && name.endsWith(suffix)
}

function matchesWorkspacePattern(memberPath: string, pattern: string): boolean {
  const memberParts = memberPath.split('/')
  const patternParts = pattern.split('/')
  if (memberParts.length !== patternParts.length) {
    return false
  }
  return patternParts.every((part, idx) => matchesSegmentPattern(memberParts[idx], part))
}

function isMatchingMemberDir(entry: DirectoryEntry, glob: GlobPattern): boolean {
  const { name } = entry
  if (!entry.isDirectory || name.startsWith('.') || SKIPPED_GLOB_DIRS.has(name) || name === '..') {
    return false
  }
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) {
    return false
  }
  if (name.length < glob.prefix.length + glob.suffix.length) {
    return false
  }
  return name.startsWith(glob.prefix) && name.endsWith(glob.suffix)
}

async function expandWorkspaceMembers(
  worktreePath: string,
  config: UvWorkspaceConfig,
  listDir: DirLister | undefined
): Promise<{ roots: string[]; cacheable: boolean }> {
  const literals: string[] = []
  const globs: GlobPattern[] = []
  for (const raw of config.members) {
    const pattern = normalizeWorkspacePattern(raw)
    if (!pattern) {
      continue
    }
    const glob = parseGlobPattern(pattern)
    if (glob) {
      globs.push(glob)
    } else {
      literals.push(pattern)
    }
  }
  const excludes = config.exclude
    .map(normalizeWorkspacePattern)
    .filter((pattern): pattern is string => pattern !== null)

  let cacheable = true
  const parentEntries = new Map<string, readonly DirectoryEntry[]>()
  if (globs.length > 0) {
    if (!listDir) {
      cacheable = false
    } else {
      const allParents = [...new Set(globs.map((glob) => glob.parentDir))]
      const uniqueParents = allParents.slice(0, MAX_GLOB_PARENTS)
      await Promise.all(
        uniqueParents.map(async (parentDir) => {
          const absDir = parentDir ? joinWorktreePath(worktreePath, parentDir) : worktreePath
          try {
            parentEntries.set(parentDir, await listDir(absDir))
          } catch (error) {
            if (!ENOENT_PATTERN.test(errorMessage(error))) {
              cacheable = false
            }
            parentEntries.set(parentDir, [])
          }
        })
      )
    }
  }

  const members: string[] = []
  const seenMembers = new Set<string>()
  const addMember = (rawMember: string): void => {
    const normalized = normalizePosixUnderRoot(rawMember)
    if (
      !normalized ||
      seenMembers.has(normalized) ||
      members.length >= MAX_WORKSPACE_MEMBERS ||
      excludes.some((pattern) => matchesWorkspacePattern(normalized, pattern))
    ) {
      return
    }
    seenMembers.add(normalized)
    members.push(normalized)
  }

  for (const literal of literals) {
    addMember(literal)
  }
  for (const glob of globs) {
    const entries = parentEntries.get(glob.parentDir) ?? []
    const matchedNames = entries
      .filter((entry) => isMatchingMemberDir(entry, glob))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))
    for (const name of matchedNames) {
      addMember([glob.parentDir, name, glob.tail].filter(Boolean).join('/'))
    }
  }

  // Prioritize `<member>/src` ahead of flat `<member>` roots so `src/` layouts keep the probe budget.
  const roots: string[] = []
  const seenRoots = new Set<string>()
  const addRoot = (rawRoot: string): void => {
    const normalized = normalizePosixUnderRoot(rawRoot)
    if (normalized && !seenRoots.has(normalized) && roots.length < MAX_WORKSPACE_ROOTS) {
      seenRoots.add(normalized)
      roots.push(normalized)
    }
  }
  for (const member of members) {
    addRoot(`${member}/src`)
  }
  for (const member of members) {
    addRoot(member)
  }
  return { roots, cacheable }
}

/** Loads & caches Python source roots from root `pyproject.toml` `[tool.uv.workspace]`. */
export async function loadPythonWorkspaceRoots(
  worktreePath: string,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  listDir: DirLister | undefined,
  cacheScopeKey = 'local'
): Promise<readonly string[]> {
  const key = `${cacheScopeKey}\0${worktreePath}`
  const cached = workspaceRootsCache.get(key)
  if (cached) {
    return cached
  }
  const inFlight = inFlightLoads.get(key)
  if (inFlight) {
    return inFlight
  }
  const epoch = cacheEpoch
  const promise = (async (): Promise<readonly string[]> => {
    try {
      const data = await readFile(joinWorktreePath(worktreePath, 'pyproject.toml'))
      if (!data || data.isBinary || data.content.length > MAX_PYPROJECT_BYTES) {
        if (epoch === cacheEpoch) {
          workspaceRootsCache.set(key, [])
        }
        return []
      }
      const config = parseUvWorkspaceConfig(data.content)
      if (config.members.length === 0) {
        if (epoch === cacheEpoch) {
          workspaceRootsCache.set(key, [])
        }
        return []
      }
      const { roots, cacheable } = await expandWorkspaceMembers(worktreePath, config, listDir)
      if (cacheable && epoch === cacheEpoch) {
        workspaceRootsCache.set(key, roots)
      }
      return roots
    } catch (error) {
      // Negative-cache ENOENT so repos without pyproject.toml avoid repeat reads; keep transient errors uncached.
      if (epoch === cacheEpoch && ENOENT_PATTERN.test(errorMessage(error))) {
        workspaceRootsCache.set(key, [])
      }
      return []
    }
  })().finally(() => {
    if (inFlightLoads.get(key) === promise) {
      inFlightLoads.delete(key)
    }
  })
  inFlightLoads.set(key, promise)
  return promise
}
