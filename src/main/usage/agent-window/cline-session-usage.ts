// Cline keeps each session under `~/.cline/data/sessions/<id>/`: `<id>.json` names its cwd and
// times, and `<id>.messages.json` holds every assistant response with its request's `metrics`
// (`inputTokens` is the whole prompt, cache reads and writes included, as the AI SDK reports it).

import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeRuntimePathForLocalPlatform } from '../../../shared/file-access/cross-platform-path'

export type ClineWindowUsage = {
  responses: number
  /** The whole prompt, cache reads and writes included. */
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  model: string | null
}

export function clineSessionsDir(home = homedir()): string {
  return process.env.CLINE_SESSION_DATA_DIR?.trim() || join(home, '.cline', 'data', 'sessions')
}

const SESSION_ID = /^[A-Za-z0-9_-]+$/
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function parseRecord(content: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(content)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Sums the assistant responses stamped from `from` through `to`. */
export function sumClineSessionUsage(
  messagesContent: string,
  from: number,
  to: number
): ClineWindowUsage {
  const sum: ClineWindowUsage = {
    responses: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    model: null
  }
  const messages = parseRecord(messagesContent)?.messages
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!isRecord(message) || message.role !== 'assistant' || !isRecord(message.metrics)) {
      continue
    }
    const at = message.ts
    if (typeof at !== 'number' || at < from || at > to) {
      continue
    }
    const { metrics } = message
    sum.responses += 1
    sum.inputTokens += count(metrics.inputTokens)
    sum.cacheReadTokens += count(metrics.cacheReadTokens)
    sum.cacheWriteTokens += count(metrics.cacheWriteTokens)
    sum.outputTokens += count(metrics.outputTokens)
    const model = isRecord(message.modelInfo) ? message.modelInfo.id : null
    sum.model = typeof model === 'string' ? model : sum.model
  }
  return sum
}

function messagesPath(dir: string, sessionId: string): string {
  return join(dir, sessionId, `${sessionId}.messages.json`)
}

/** One session's responses in the window; null when it has no readable messages file. */
export async function readClineSessionUsage(
  sessionId: string,
  from: number,
  to: number,
  dir = clineSessionsDir()
): Promise<ClineWindowUsage | null> {
  if (!SESSION_ID.test(sessionId)) {
    return null
  }
  const content = await readFile(messagesPath(dir, sessionId), 'utf8').catch(() => null)
  return content === null ? null : sumClineSessionUsage(content, from, to)
}

/** Sessions started in `worktreePath` that may hold responses in the window: started by `to`
 *  (Cline ids lead with the start time) and written to since `from`. */
export async function findClineSessionsInWorktree(
  worktreePath: string,
  from: number,
  to: number,
  dir = clineSessionsDir(),
  platform: NodeJS.Platform = process.platform
): Promise<string[]> {
  const entries = await readdir(dir).catch((): string[] => [])
  const wanted = normalizeRuntimePathForLocalPlatform(worktreePath, platform)
  const found: string[] = []
  for (const sessionId of entries) {
    const startedAt = Number(/^(\d+)_/.exec(sessionId)?.[1])
    if (!SESSION_ID.test(sessionId) || !Number.isFinite(startedAt) || startedAt > to) {
      continue
    }
    const written = await stat(messagesPath(dir, sessionId)).catch(() => null)
    if (!written || written.mtimeMs < from) {
      continue
    }
    const metadata = parseRecord(
      await readFile(join(dir, sessionId, `${sessionId}.json`), 'utf8').catch(() => '')
    )
    const cwd = metadata?.cwd ?? metadata?.workspace_root
    if (typeof cwd === 'string' && normalizeRuntimePathForLocalPlatform(cwd, platform) === wanted) {
      found.push(sessionId)
    }
  }
  return found
}
