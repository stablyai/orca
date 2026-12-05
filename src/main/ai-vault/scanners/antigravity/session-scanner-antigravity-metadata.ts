import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseJsonObject } from '../../parsing/session-json-object'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'

export const ANTIGRAVITY_INDEX_MAX_BYTES = 4 * 1024 * 1024
const MAX_INDEX_ENTRIES = 10_000

type JsonRecord = Record<string, unknown>
function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function record(value: unknown): JsonRecord | null {
  return isRecord(value) ? value : null
}
function entries(value: unknown): [string, unknown][] {
  const object = record(value)
  return object ? Object.entries(object).slice(0, MAX_INDEX_ENTRIES) : []
}
function parse(content: string | null): JsonRecord | null {
  return content && Buffer.byteLength(content) <= ANTIGRAVITY_INDEX_MAX_BYTES
    ? parseJsonObject(content)
    : null
}
function unique(map: Map<string, string | null>, id: string, path: string | null): void {
  if (!id || id.length > 512 || (path !== null && (!path || path.length > 4096))) {
    return
  }
  if (map.has(id) && map.get(id) !== path) {
    map.set(id, null)
  } else if (!map.has(id)) {
    map.set(id, path)
  }
}

const HISTORY_SUFFIX_RE = /([\\/])history\.jsonl$/

function antigravityRootDirWithSeparator(historyPath: string): { root: string; separator: string } {
  // Reuse the separator beside `history.jsonl`: a POSIX directory name may contain backslashes or newlines.
  const match = HISTORY_SUFFIX_RE.exec(historyPath)
  if (match) {
    return { root: historyPath.slice(0, match.index), separator: match[1] ?? '/' }
  }
  const separator = historyPath.includes('\\') && !historyPath.includes('/') ? '\\' : '/'
  return { root: historyPath, separator }
}

export function antigravityCachePath(historyPath: string, fileName: string): string {
  const { root, separator } = antigravityRootDirWithSeparator(historyPath)
  return `${root}${separator}cache${separator}${fileName}`
}

export function antigravitySummariesDbPath(historyPath: string): string {
  const { root, separator } = antigravityRootDirWithSeparator(historyPath)
  return `${root}${separator}conversation_summaries.db`
}

export function antigravityMetadataWorkspaces(
  contents: {
    metadata: string | null
    projects: string | null
    lastConversations: string | null
  },
  homePaths: readonly string[] = []
): { paths: Map<string, string | null>; workspaceUriPathById: Map<string, string | null> } {
  const projectPaths = new Map<string, string | null>()
  for (const [key, value] of entries(parse(contents.projects))) {
    if (typeof value !== 'string') {
      continue
    }
    if (/^(?:[/\\]|[A-Za-z]:[/\\])/.test(key)) {
      unique(projectPaths, value, key)
    } else if (/^(?:[/\\]|[A-Za-z]:[/\\])/.test(value)) {
      unique(projectPaths, key, value)
    }
  }
  const paths = new Map<string, string | null>()
  for (const [path, id] of entries(parse(contents.lastConversations))) {
    if (typeof id === 'string' && /^(?:[/\\]|[A-Za-z]:[/\\])/.test(path)) {
      unique(paths, id, path)
    }
  }
  const workspaceUriPathById = new Map<string, string | null>()
  for (const [id, value] of entries(parse(contents.metadata)?.conversations)) {
    const summary = record(record(value)?.summary)
    const projectId = summary?.ProjectID
    const path = typeof projectId === 'string' ? projectPaths.get(projectId) : undefined
    if (path !== undefined) {
      unique(paths, id, path)
    }
    // `agy acp` chats keep no history.jsonl and share the CLI's default project, so only this
    // names their folder.
    const uriPath = antigravityWorkspacePath(summary?.WorkspaceURIs, homePaths)
    if (uriPath !== undefined) {
      unique(workspaceUriPathById, id, uriPath)
    }
  }
  return { paths, workspaceUriPathById }
}

const MAX_WORKSPACE_URI_ENTRIES = 16

function workspaceUriPath(uri: unknown): string | undefined {
  if (typeof uri !== 'string') {
    return undefined
  }
  try {
    const url = new URL(uri)
    if (url.protocol !== 'file:') {
      return undefined
    }
    // The URI carries the recording host's path style; VS Code-style serializers encode the drive colon.
    const windows = url.host !== '' || /^\/[A-Za-z](?::|%3[Aa])(?:\/|$)/.test(url.pathname)
    return fileURLToPath(url, { windows })
  } catch {
    return undefined
  }
}

/** A launcher that ran from its own scratch dir records that dir beside the folders it was given. */
const SCRATCH_DIR_RE = /[\\/](?:tmp|temp)(?=[\\/]|$)/i

/** The home folder a scanned Antigravity install recorded its URIs from: a WSL share's guest path, not the UNC one. */
export function antigravityHomePathsForScanRoot(dbPath: string): string[] {
  const home = /^(.*?)[\\/]\.gemini[\\/]/i.exec(dbPath)?.[1]
  if (!home) {
    return []
  }
  const guest = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/][^\\/]+[\\/](.+)$/i.exec(home)?.[1]
  return [guest ? `/${guest.replace(/\\/g, '/')}` : home]
}

function isScratchOrHomePath(path: string, homePaths: readonly string[]): boolean {
  const normalized = normalizeRuntimePathForComparison(path)
  if (normalized === normalizeRuntimePathForComparison(homedir())) {
    return true
  }
  if (homePaths.some((home) => normalizeRuntimePathForComparison(home) === normalized)) {
    return true
  }
  const scratch = normalizeRuntimePathForComparison(tmpdir())
  return SCRATCH_DIR_RE.test(path) || normalized === scratch || normalized.startsWith(`${scratch}/`)
}

/** `agy` records the launcher's cwd first and adds extras (a scratch bridge dir, the home folder) beside it. */
export function antigravityWorkspacePath(
  uris: unknown,
  homePaths: readonly string[] = []
): string | undefined {
  if (!Array.isArray(uris)) {
    return undefined
  }
  const paths = uris
    .slice(0, MAX_WORKSPACE_URI_ENTRIES)
    .map(workspaceUriPath)
    .filter((path) => path !== undefined)
  return paths.find((path) => !isScratchOrHomePath(path, homePaths)) ?? paths[0]
}

export function antigravityMetadataTitles(metadata: string | null): Map<string, string> {
  const titles = new Map<string, string>()
  for (const [id, value] of entries(parse(metadata)?.conversations)) {
    if (!id || id.length > 512) {
      continue
    }
    const summary = record(record(value)?.summary)
    const rawTitle = typeof summary?.Title === 'string' ? summary.Title : null
    const title = rawTitle ? normalizeTitleText(rawTitle) : null
    if (title) {
      titles.set(id, title)
    }
  }
  return titles
}

export async function readBoundedAntigravityIndex(
  chunks: AsyncIterable<Buffer>
): Promise<string | null> {
  const retained: Buffer[] = []
  let bytes = 0
  for await (const chunk of chunks) {
    bytes += chunk.length
    if (bytes > ANTIGRAVITY_INDEX_MAX_BYTES) {
      return null
    }
    retained.push(chunk)
  }
  return Buffer.concat(retained, bytes).toString('utf8')
}
