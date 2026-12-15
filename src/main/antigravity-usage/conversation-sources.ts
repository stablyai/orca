import { lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import {
  ANTIGRAVITY_ACP_HOME,
  ANTIGRAVITY_HISTORY_ROOTS
} from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { uncRouteKey } from '../../shared/file-access/wsl-paths'
import type { Conversation } from './conversation-database'
import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'

export type CachedConversation = Conversation & {
  id: string
  path: string
  stamp: string
  cwd: string | null
}

export async function listDirectory(path: string) {
  try {
    if (!(await lstat(path)).isDirectory()) {
      return []
    }
    return await readdir(path, { withFileTypes: true })
  } catch (error) {
    if (isMissingTranscriptPathError(error)) {
      return []
    }
    throw error
  }
}

export async function conversationRoots(userData: string) {
  const homes = new Set([
    join(homedir(), '.gemini'),
    join(userData, 'antigravity-agy-chat'),
    join(userData, 'antigravity-chat')
  ])
  const configured = process.env.GEMINI_HOME?.trim()
  if (configured && isAbsolute(configured)) {
    homes.add(configured)
  }
  const roots = new Set<string>()
  const parents = [join(userData, 'agy-sessions')]
  for (const home of homes) {
    if (uncRouteKey(home)) {
      continue
    }
    for (const name of [...ANTIGRAVITY_HISTORY_ROOTS, ANTIGRAVITY_ACP_HOME]) {
      roots.add(join(home, name))
    }
    parents.push(join(home, 'sessions'))
  }
  const unavailableParents = new Set<string>()
  for (const parent of parents) {
    if (uncRouteKey(parent)) {
      continue
    }
    try {
      for (const slot of await listDirectory(parent)) {
        if (slot.isDirectory()) {
          roots.add(join(parent, slot.name))
        }
      }
    } catch {
      unavailableParents.add(parent)
    }
  }
  return { roots: [...roots].sort(), unavailableParents }
}

export async function fingerprint(path: string) {
  const main = await lstat(path)
  const wal = await lstat(`${path}-wal`).catch((error: unknown) => {
    if (isMissingTranscriptPathError(error)) {
      return null
    }
    throw error
  })
  if (!main.isFile() || (wal && !wal.isFile())) {
    throw new Error('Expected regular Antigravity database files')
  }
  return JSON.stringify([
    main.dev,
    main.ino,
    main.ctimeMs,
    main.mtimeMs,
    main.size,
    wal?.ino,
    wal?.ctimeMs,
    wal?.mtimeMs,
    wal?.size
  ])
}

export function validSnapshot(entry: CachedConversation) {
  return (
    typeof entry.path === 'string' &&
    typeof entry.id === 'string' &&
    basename(dirname(entry.path)) === 'conversations' &&
    basename(entry.path) === `${entry.id}.db` &&
    typeof entry.stamp === 'string' &&
    (entry.cwd === null || typeof entry.cwd === 'string') &&
    Array.isArray(entry.ancestorIds) &&
    entry.ancestorIds.every((id) => typeof id === 'string') &&
    Array.isArray(entry.readings) &&
    entry.readings.every(
      (r) =>
        r &&
        typeof r.responseId === 'string' &&
        r.responseId.length > 0 &&
        (r.timestamp === null ||
          (typeof r.timestamp === 'string' && Number.isFinite(Date.parse(r.timestamp)))) &&
        (r.model === null || typeof r.model === 'string') &&
        [r.inputTokens, r.cachedInputTokens, r.outputTokens].every(
          (n) => Number.isSafeInteger(n) && n >= 0
        ) &&
        r.cachedInputTokens <= r.inputTokens &&
        r.inputTokens + r.outputTokens > 0 &&
        Number.isSafeInteger(r.inputTokens + r.outputTokens) &&
        (r.reasoningOutputTokens === null ||
          (Number.isSafeInteger(r.reasoningOutputTokens) &&
            r.reasoningOutputTokens >= 0 &&
            r.reasoningOutputTokens <= r.outputTokens))
    )
  )
}
