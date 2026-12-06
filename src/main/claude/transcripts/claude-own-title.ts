import { lstat, open, readdir, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import {
  encodeClaudeProjectPaths,
  isClaudeProjectOwnBucketName,
  mayBeHashedClaudeProjectBucketName
} from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import type { ClaudeSession } from '../structured/claude-structured-session-state'

export const CLAUDE_OWN_TITLE_READ_BYTES = 64 * 1024

const isSafeId = (id: string) => id.length > 0 && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)

function isAiTitleEntry(value: unknown): value is { type: 'ai-title'; aiTitle?: unknown } {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'ai-title'
}

function lastAiTitleInChunk(chunk: string): string | null {
  const lines = chunk.split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim()
    if (!line || !line.includes('"ai-title"')) {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(line)
      const title = isAiTitleEntry(parsed)
        ? normalizeAgentSessionConversationName(parsed.aiTitle)
        : null
      if (title) {
        return title
      }
    } catch {
      // Partial boundary lines or malformed JSONL entries fall through.
    }
  }
  return null
}

async function readSlice(handle: FileHandle, offset: number, length: number): Promise<string> {
  const buffer = Buffer.allocUnsafe(length)
  const { bytesRead } = await handle.read(buffer, 0, length, offset)
  return bytesRead > 0 ? buffer.toString('utf8', 0, bytesRead) : ''
}

/** Read Claude's last automatic `ai-title` from a bounded 64 KB head/tail window. */
export async function readClaudeOwnTitle(filePath: string): Promise<string | null> {
  let handle: FileHandle | undefined
  try {
    handle = await open(filePath, 'r')
    const info = await handle.stat()
    if (!info.isFile() || info.size <= 0) {
      return null
    }
    const tailOffset = Math.max(0, info.size - CLAUDE_OWN_TITLE_READ_BYTES)
    const fromTail = lastAiTitleInChunk(await readSlice(handle, tailOffset, info.size - tailOffset))
    if (fromTail || tailOffset === 0) {
      return fromTail
    }
    return lastAiTitleInChunk(
      await readSlice(handle, 0, Math.min(CLAUDE_OWN_TITLE_READ_BYTES, info.size))
    )
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

type LiveSessionRef = {
  providerSessionId: string
  initialization: Pick<ClaudeSession['initialization'], 'claudeConfigDir' | 'cwd'>
}

/** Probe the live session's cwd bucket(s) in O(1); only >200-char hashed buckets list projectsDir. */
export async function readLiveClaudeOwnTitle(
  sessions: ReadonlyMap<string, LiveSessionRef>,
  sessionId: string
): Promise<string | null> {
  const session = sessions.get(sessionId)
  const providerSessionId = session?.providerSessionId?.trim() ?? ''
  const claudeConfigDir = session?.initialization.claudeConfigDir ?? ''
  const cwd = session?.initialization.cwd?.trim() ?? ''
  if (!isSafeId(providerSessionId) || !claudeConfigDir || !cwd) {
    return null
  }
  const projectsDir = join(claudeConfigDir, 'projects')
  const fileName = `${providerSessionId}.jsonl`
  const encodedBuckets = encodeClaudeProjectPaths(cwd)
  for (const bucket of encodedBuckets) {
    const bucketDir = join(projectsDir, bucket)
    const candidate = join(bucketDir, fileName)
    if (
      (await lstat(bucketDir).catch(() => null))?.isDirectory() &&
      (await lstat(candidate).catch(() => null))?.isFile()
    ) {
      return readClaudeOwnTitle(candidate)
    }
  }
  if (!encodedBuckets.some(mayBeHashedClaudeProjectBucketName)) {
    return null
  }
  const entries = await readdir(projectsDir, { withFileTypes: true }).catch(() => null)
  for (const entry of entries ?? []) {
    if (
      entry.isDirectory() &&
      encodedBuckets.some((encoded) => isClaudeProjectOwnBucketName(entry.name, encoded))
    ) {
      const candidate = join(projectsDir, entry.name, fileName)
      if ((await lstat(candidate).catch(() => null))?.isFile()) {
        return readClaudeOwnTitle(candidate)
      }
    }
  }
  return null
}
