import { open, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  record,
  type JsonRecord
} from '../../shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import { readJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import { extractString } from '../../shared/text/trimmed-string'

const CHAT_HEAD_BYTES = 16 * 1024

export type QwenSessionCwdIndex = {
  cwdBySession: Map<string, string | null>
  fingerprint: string
}

type HintSource = { path: string; kind: 'usage-record' | 'chat' }

let cachedIndex: QwenSessionCwdIndex | null = null
/** Test-only counter of full parses (not cache hits). */
let parseCountForTests = 0

function isMissingPathError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function pickCwd(entry: JsonRecord): string | null {
  const cwd = extractString(entry.cwd)
  if (cwd) {
    return cwd
  }
  // usage_record.jsonl keeps the workspace in `project` when cwd is absent.
  const project = extractString(entry.project)
  return project && (project.includes('/') || project.includes('\\')) ? project : null
}

function rememberCwd(
  cwdBySession: Map<string, string | null>,
  sessionId: string,
  cwd: string | null
): void {
  if (cwd !== null) {
    cwdBySession.set(sessionId, cwd)
    return
  }
  if (!cwdBySession.has(sessionId)) {
    cwdBySession.set(sessionId, null)
  }
}

function parseRecord(line: string): JsonRecord | undefined {
  try {
    return record(JSON.parse(line.trim()))
  } catch {
    return undefined
  }
}

/** Hint files in merge order: per root, usage_record first, then chats (later sources win). */
async function listHintSources(
  qwenHomes: readonly string[]
): Promise<{ sources: HintSource[]; complete: boolean }> {
  const sources: HintSource[] = []
  let complete = true
  const listDir = async (dir: string) => {
    try {
      return await readdir(dir, { withFileTypes: true })
    } catch (error) {
      complete &&= isMissingPathError(error)
      return []
    }
  }
  for (const runtimeRoot of qwenHomes) {
    sources.push({ path: join(runtimeRoot, 'usage_record.jsonl'), kind: 'usage-record' })
    const projectsDir = join(runtimeRoot, 'projects')
    for (const project of await listDir(projectsDir)) {
      // Follow symlinked project dirs the same way token-shard discovery follows linked jsonl files.
      if (!project.isDirectory() && !project.isSymbolicLink()) {
        continue
      }
      const chatsDir = join(projectsDir, project.name, 'chats')
      const chats = (await listDir(chatsDir))
        .filter((chat) => (chat.isFile() || chat.isSymbolicLink()) && chat.name.endsWith('.jsonl'))
        .map((chat) => chat.name)
        .sort()
      for (const name of chats) {
        sources.push({ path: join(chatsDir, name), kind: 'chat' })
      }
    }
  }
  return { sources, complete }
}

async function readChatHead(path: string): Promise<string> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(CHAT_HEAD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, CHAT_HEAD_BYTES, 0)
    const text = buffer.toString('utf8', 0, bytesRead)
    const newline = text.indexOf('\n')
    return newline === -1 ? text : text.slice(0, newline)
  } finally {
    await handle.close()
  }
}

async function indexHintSource(
  source: HintSource,
  cwdBySession: Map<string, string | null>
): Promise<void> {
  if (source.kind === 'chat') {
    const parsed = parseRecord(await readChatHead(source.path))
    rememberCwd(
      cwdBySession,
      basename(source.path, '.jsonl'),
      parsed ? extractString(parsed.cwd) : null
    )
    return
  }
  for await (const { line } of readJsonlLinesFromOffset(source.path, 0)) {
    const parsed = line.trim() ? parseRecord(line) : undefined
    const sessionId = parsed ? extractString(parsed.sessionId) : null
    // Rollup rows may repeat; last path wins. Token totals in this file are never read.
    if (parsed && sessionId) {
      rememberCwd(cwdBySession, sessionId, pickCwd(parsed))
    }
  }
}

/**
 * Workspace hints for attribution; does not read token totals from `usage_record.jsonl`.
 * Memoized on BigInt file identity and change times; an index with any failed read is never reused.
 */
export async function buildQwenSessionCwdIndex(
  qwenHomes: readonly string[]
): Promise<QwenSessionCwdIndex> {
  const { sources, complete: listed } = await listHintSources(qwenHomes)
  let complete = listed
  const readable: HintSource[] = []
  // Parts stay in merge order (never sorted): the merge is last-root-wins.
  const fingerprintParts: string[] = []
  for (const source of sources) {
    try {
      const info = await stat(source.path, { bigint: true })
      if (info.isFile()) {
        readable.push(source)
        fingerprintParts.push(
          `${source.path}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
        )
      }
    } catch (error) {
      complete &&= isMissingPathError(error)
    }
  }
  const fingerprint = fingerprintParts.join('\n')
  if (complete && cachedIndex?.fingerprint === fingerprint) {
    return cachedIndex
  }

  parseCountForTests += 1
  const cwdBySession = new Map<string, string | null>()
  for (const source of readable) {
    try {
      await indexHintSource(source, cwdBySession)
    } catch (error) {
      // Hints are best-effort; a bad source must not abort token-shard scans.
      complete = false
      console.warn('[qwen-usage] Could not read attribution hints:', source.path, error)
    }
  }
  const index = { cwdBySession, fingerprint }
  cachedIndex = complete ? index : null
  return index
}

/** Test-only: drop memoized attribution sources between fixture dirs. */
export function resetQwenSessionCwdIndexCacheForTests(): void {
  cachedIndex = null
  parseCountForTests = 0
}

/** Test-only: how many times sources were fully parsed (not cache-served). */
export function getQwenSessionCwdIndexParseCountForTests(): number {
  return parseCountForTests
}
