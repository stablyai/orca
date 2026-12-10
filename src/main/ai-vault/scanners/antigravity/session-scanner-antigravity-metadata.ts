import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseJsonObject } from '../../parsing/session-json-object'
import { normalizeExplicitTitleText } from '../../parsing/session-scanner-text-normalization'

export const ANTIGRAVITY_INDEX_MAX_BYTES = 32 * 1024 * 1024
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
  return object ? Object.entries(object).slice(-MAX_INDEX_ENTRIES) : []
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
): {
  paths: Map<string, string | null>
  workspaceUriPathById: Map<string, string | null>
  titleById: Map<string, string>
} {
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
  const selectWorkspace = createAntigravityWorkspaceSelector(homePaths)
  const workspaceUriPathById = new Map<string, string | null>()
  const titleById = new Map<string, string>()
  for (const [id, value] of entries(parse(contents.metadata)?.conversations)) {
    const summary = record(record(value)?.summary)
    const projectId = summary?.ProjectID
    const path = typeof projectId === 'string' ? projectPaths.get(projectId) : undefined
    if (path !== undefined) {
      unique(paths, id, path)
    }
    // `agy acp` chats keep no history.jsonl and share the CLI's default project, so only this
    // names their folder.
    const uriPath = selectWorkspace(summary?.WorkspaceURIs)
    if (uriPath !== undefined) {
      unique(workspaceUriPathById, id, uriPath)
    }
    if (id && id.length <= 512 && typeof summary?.Title === 'string') {
      const title = normalizeExplicitTitleText(summary.Title)
      if (title) {
        titleById.set(id, title)
      }
    }
  }
  return { paths, workspaceUriPathById, titleById }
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

/** Cross-platform OS temp roots (normalized via normalizeRuntimePathForComparison) that bridge launchers use. */
const SYSTEM_TEMP_ROOT_RE =
  /^(?:(?:\/private)?\/(?:tmp|var\/tmp|var\/folders\/[^/]+\/[^/]+\/T)|\/\/wsl\/[^/]+\/(?:var\/)?tmp|[a-z]:\/(?:windows\/temp|users\/[^/]+\/appdata\/local\/temp|tmp|temp))(?:\/|$)/

export type AntigravityWorkspaceSelector = (uris: unknown) => string | undefined

/** The home folder(s) a scanned Antigravity install records URIs from (WSL retains both guest and UNC forms). */
export function antigravityHomePathsForScanRoot(dbPath: string): string[] {
  const home = /^(.*?)[\\/]\.gemini[\\/]/i.exec(dbPath)?.[1]
  if (!home) {
    return []
  }
  const guest = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/][^\\/]+[\\/](.+)$/i.exec(home)?.[1]
  return guest ? [`/${guest.replace(/\\/g, '/')}`, home] : [home]
}

function normalizedHostTempRoots(): readonly string[] {
  const scratch = normalizeRuntimePathForComparison(tmpdir())
  if (!scratch || scratch === '/' || /^[a-z]:\/$/.test(scratch)) {
    return []
  }
  if (scratch.startsWith('/private/var/')) {
    return [scratch, scratch.slice('/private'.length)]
  }
  if (scratch.startsWith('/var/')) {
    return [scratch, `/private${scratch}`]
  }
  return [scratch]
}

/** Reuse normalized home/temp roots across rows; single-URI inputs skip classification entirely. */
export function createAntigravityWorkspaceSelector(
  homePaths: readonly string[] = []
): AntigravityWorkspaceSelector {
  let normalizedHomes: ReadonlySet<string> | null = null
  let hostTempRoots: readonly string[] | null = null

  const isScratchOrHome = (path: string): boolean => {
    if (normalizedHomes === null) {
      const homes = new Set<string>([normalizeRuntimePathForComparison(homedir())])
      for (const home of homePaths) {
        homes.add(normalizeRuntimePathForComparison(home))
      }
      normalizedHomes = homes
      hostTempRoots = normalizedHostTempRoots()
    }
    const normalized = normalizeRuntimePathForComparison(path)
    if (normalizedHomes.has(normalized) || SYSTEM_TEMP_ROOT_RE.test(normalized)) {
      return true
    }
    return hostTempRoots!.some(
      (scratch) => normalized === scratch || normalized.startsWith(`${scratch}/`)
    )
  }

  return (uris) => {
    if (!Array.isArray(uris) || uris.length === 0) {
      return undefined
    }
    if (uris.length === 1) {
      return workspaceUriPath(uris[0])
    }
    const limit = Math.min(uris.length, MAX_WORKSPACE_URI_ENTRIES)
    let firstPath: string | undefined
    for (let index = 0; index < limit; index++) {
      const path = workspaceUriPath(uris[index])
      if (path === undefined) {
        continue
      }
      if (firstPath === undefined) {
        firstPath = path
        if (index === limit - 1) {
          return firstPath
        }
      }
      if (!isScratchOrHome(path)) {
        return path
      }
    }
    return firstPath
  }
}

/** `agy` records the launcher's cwd first and adds extras (a scratch bridge dir, the home folder) beside it. */
export function antigravityWorkspacePath(
  uris: unknown,
  homePaths: readonly string[] = []
): string | undefined {
  return createAntigravityWorkspaceSelector(homePaths)(uris)
}

export function antigravityMetadataTitles(metadata: string | null): Map<string, string> {
  const titles = new Map<string, string>()
  for (const [id, value] of entries(parse(metadata)?.conversations)) {
    if (!id || id.length > 512) {
      continue
    }
    const summary = record(record(value)?.summary)
    const rawTitle = typeof summary?.Title === 'string' ? summary.Title : null
    const title = rawTitle ? normalizeExplicitTitleText(rawTitle) : null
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
