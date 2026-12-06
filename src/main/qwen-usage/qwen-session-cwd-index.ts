import type { Dirent } from 'node:fs'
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

type QwenSessionCwdIndexCache = {
  rootsKey: string
  fingerprint: string
  cwdBySession: Map<string, string | null>
}

let cachedIndex: QwenSessionCwdIndexCache | null = null
/** Test-only counter of full parses (not cache hits). */
let parseCountForTests = 0

function pickCwd(entry: JsonRecord): string | null {
  const cwd = extractString(entry.cwd)
  if (cwd) {
    return cwd
  }
  // usage_record.jsonl keeps the workspace in `project` when cwd is absent.
  const project = extractString(entry.project)
  return project && (project.includes('/') || project.includes('\\')) ? project : null
}

function pickSessionId(entry: JsonRecord): string | null {
  return extractString(entry.sessionId)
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

/** Stat-only fingerprint entry; missing files contribute nothing. */
async function pushFileFingerprint(path: string, fingerprintParts: string[]): Promise<boolean> {
  try {
    const fileStat = await stat(path)
    if (!fileStat.isFile()) {
      return false
    }
    fingerprintParts.push(`${path}:${fileStat.mtimeMs}:${fileStat.size}`)
    return true
  } catch {
    return false
  }
}

async function collectUsageRecordFingerprint(
  path: string,
  fingerprintParts: string[]
): Promise<void> {
  await pushFileFingerprint(path, fingerprintParts)
}

async function collectProjectChatFingerprints(
  runtimeRoot: string,
  fingerprintParts: string[]
): Promise<void> {
  const projectsDir = join(runtimeRoot, 'projects')
  let projectEntries: Dirent[]
  try {
    projectEntries = await readdir(projectsDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const projectEntry of projectEntries) {
    // Follow symlinked project dirs the same way token-shard discovery follows linked jsonl files.
    if (!projectEntry.isDirectory() && !projectEntry.isSymbolicLink()) {
      continue
    }
    const chatsDir = join(projectsDir, projectEntry.name, 'chats')
    let chatEntries: Dirent[]
    try {
      chatEntries = await readdir(chatsDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const chatEntry of chatEntries) {
      if (
        (!chatEntry.isFile() && !chatEntry.isSymbolicLink()) ||
        !chatEntry.name.endsWith('.jsonl')
      ) {
        continue
      }
      await pushFileFingerprint(join(chatsDir, chatEntry.name), fingerprintParts)
    }
  }
}

/** Walk attribution sources and build a mtime/size fingerprint without reading contents. */
async function collectStatFingerprint(qwenHomes: readonly string[]): Promise<string> {
  const fingerprintParts: string[] = []
  for (const runtimeRoot of qwenHomes) {
    await collectUsageRecordFingerprint(join(runtimeRoot, 'usage_record.jsonl'), fingerprintParts)
    await collectProjectChatFingerprints(runtimeRoot, fingerprintParts)
  }
  return fingerprintParts.sort().join('|')
}

async function indexUsageRecordJsonl(
  path: string,
  cwdBySession: Map<string, string | null>
): Promise<void> {
  try {
    await stat(path)
  } catch {
    return
  }
  for await (const { line } of readJsonlLinesFromOffset(path, 0)) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    let parsed: JsonRecord | undefined
    try {
      parsed = record(JSON.parse(trimmed))
    } catch {
      continue
    }
    if (!parsed) {
      continue
    }
    const sessionId = pickSessionId(parsed)
    if (!sessionId) {
      continue
    }
    // Rollup rows may repeat; last path wins. Token totals in this file are never read.
    rememberCwd(cwdBySession, sessionId, pickCwd(parsed))
  }
}

async function readBoundedFirstLine(path: string, maxBytes: number): Promise<string | null> {
  let handle
  try {
    handle = await open(path, 'r')
  } catch {
    return null
  }
  try {
    const fileStat = await handle.stat()
    const toRead = Math.min(maxBytes, fileStat.size)
    if (toRead <= 0) {
      return null
    }
    const buffer = Buffer.alloc(toRead)
    const { bytesRead } = await handle.read(buffer, 0, toRead, 0)
    const text = buffer.toString('utf8', 0, bytesRead)
    const newline = text.indexOf('\n')
    const firstLine = (newline === -1 ? text : text.slice(0, newline)).trim()
    return firstLine || null
  } finally {
    await handle.close()
  }
}

async function indexProjectChatFile(
  path: string,
  cwdBySession: Map<string, string | null>
): Promise<void> {
  const sessionId = basename(path, '.jsonl')
  if (!sessionId) {
    return
  }
  // Symlinks to directories can pass Dirent checks; only regular files are chat logs.
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) {
    return
  }
  const firstLine = await readBoundedFirstLine(path, CHAT_HEAD_BYTES)
  if (!firstLine) {
    rememberCwd(cwdBySession, sessionId, null)
    return
  }
  let parsed: JsonRecord | undefined
  try {
    parsed = record(JSON.parse(firstLine))
  } catch {
    rememberCwd(cwdBySession, sessionId, null)
    return
  }
  if (!parsed) {
    rememberCwd(cwdBySession, sessionId, null)
    return
  }
  rememberCwd(cwdBySession, sessionId, extractString(parsed.cwd))
}

async function indexProjectChats(
  runtimeRoot: string,
  cwdBySession: Map<string, string | null>
): Promise<void> {
  const projectsDir = join(runtimeRoot, 'projects')
  let projectEntries: Dirent[]
  try {
    projectEntries = await readdir(projectsDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const projectEntry of projectEntries) {
    if (!projectEntry.isDirectory() && !projectEntry.isSymbolicLink()) {
      continue
    }
    const chatsDir = join(projectsDir, projectEntry.name, 'chats')
    let chatEntries: Dirent[]
    try {
      chatEntries = await readdir(chatsDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const chatEntry of chatEntries) {
      if (
        (!chatEntry.isFile() && !chatEntry.isSymbolicLink()) ||
        !chatEntry.name.endsWith('.jsonl')
      ) {
        continue
      }
      await indexProjectChatFile(join(chatsDir, chatEntry.name), cwdBySession)
    }
  }
}

async function buildIndexUncached(
  qwenHomes: readonly string[],
  fingerprint: string
): Promise<QwenSessionCwdIndex> {
  parseCountForTests += 1
  const cwdBySession = new Map<string, string | null>()
  for (const runtimeRoot of qwenHomes) {
    // Attribution hints are best-effort; a bad usage_record must not abort token-shard scans.
    try {
      await indexUsageRecordJsonl(join(runtimeRoot, 'usage_record.jsonl'), cwdBySession)
    } catch (error) {
      console.warn('[qwen-usage] Could not read usage_record.jsonl attribution hints:', error)
    }
    await indexProjectChats(runtimeRoot, cwdBySession)
  }
  return { cwdBySession, fingerprint }
}

/**
 * Workspace hints for attribution; does not read token totals from `usage_record.jsonl`.
 * Stats sources first and reuses the memoized map when the fingerprint is unchanged.
 */
export async function buildQwenSessionCwdIndex(
  qwenHomes: readonly string[]
): Promise<QwenSessionCwdIndex> {
  const rootsKey = [...qwenHomes].sort().join('\0')
  // Stat-only fingerprint first so unchanged history skips full JSONL/chat parses.
  const fingerprint = await collectStatFingerprint(qwenHomes)
  if (cachedIndex?.rootsKey === rootsKey && cachedIndex.fingerprint === fingerprint) {
    return { cwdBySession: cachedIndex.cwdBySession, fingerprint }
  }
  const { cwdBySession } = await buildIndexUncached(qwenHomes, fingerprint)
  cachedIndex = { rootsKey, fingerprint, cwdBySession }
  return { cwdBySession, fingerprint }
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
