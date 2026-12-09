import { lstat, readdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { buildOpenCodeSqliteCandidatePath } from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import {
  isAiVaultDatabaseRowAgent,
  type AiVaultSessionDeleteRemoval
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type { AiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { antigravitySiblingTranscriptPath } from '../scanners/antigravity/session-scanner-antigravity-paths'
import {
  cursorChatMetaPath,
  readCursorChatMeta,
  readCursorDesktopProjectCwd
} from '../scanners/cursor/session-scanner-cursor-chat-meta'

const OPENCODE_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/

const COMPANION_FILE_LIMIT = 2_000
export type FileSnap = { size: bigint; mtimeNs: bigint }

export const statFileBigInt = (path: string): Promise<FileSnap | 'missing' | null> =>
  lstat(path, { bigint: true }).then(
    (s) => (s.isFile() ? { size: s.size, mtimeNs: s.mtimeNs } : null),
    (e) => (isENOENT(e) ? 'missing' : null)
  )

export async function snapshotRemovals(
  removals: readonly AiVaultSessionDeleteRemoval[],
  signal?: AbortSignal
): Promise<Map<string, FileSnap> | null> {
  const files = new Map<string, FileSnap>()
  let visited = 0
  const add = async (p: string): Promise<boolean> => {
    if (++visited > COMPANION_FILE_LIMIT) {
      return false
    }
    const snap = await statFileBigInt(p)
    if (snap && snap !== 'missing') {
      files.set(p, snap)
    }
    return snap !== null
  }
  for (const r of removals) {
    signal?.throwIfAborted()
    if (r.kind === 'file') {
      if (!(await add(r.path))) {
        return null
      }
      continue
    }
    for (const stack = [r.path]; stack.length > 0;) {
      signal?.throwIfAborted()
      const dir = stack.pop()!
      const entries = await readdir(dir, { withFileTypes: true }).catch((e) =>
        isENOENT(e) ? [] : null
      )
      if (!entries || visited + entries.length > COMPANION_FILE_LIMIT) {
        return null
      }
      for (const entry of entries) {
        const child = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (++visited > COMPANION_FILE_LIMIT) {
            return null
          }
          stack.push(child)
        } else if (!(await add(child))) {
          return null
        }
      }
    }
  }
  return files
}

export const snapsEqual = (
  a: ReadonlyMap<string, FileSnap>,
  b: ReadonlyMap<string, FileSnap>
): boolean =>
  a.size === b.size &&
  [...a].every(([k, v]) => b.get(k)?.size === v.size && b.get(k)?.mtimeNs === v.mtimeNs)

/** Bytes a removal frees; symlinks count as themselves, never their targets. */
export async function measureAiVaultRemovalBytes(
  path: string,
  signal?: AbortSignal
): Promise<number> {
  signal?.throwIfAborted()
  const stats = await lstat(path).catch(() => null)
  if (!stats) {
    return 0
  }
  if (!stats.isDirectory()) {
    return stats.size
  }
  const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
  let total = 0
  for (const entry of entries) {
    signal?.throwIfAborted()
    total += await measureAiVaultRemovalBytes(join(path, entry.name), signal)
  }
  return total
}

function splitDbSessionPath(candidatePath: string): { dbPath: string; sessionId: string } | null {
  const separatorIndex = candidatePath.lastIndexOf('#')
  if (separatorIndex <= 0 || separatorIndex === candidatePath.length - 1) {
    return null
  }
  return {
    dbPath: candidatePath.slice(0, separatorIndex),
    sessionId: candidatePath.slice(separatorIndex + 1)
  }
}

// A scanned row stores the database path and the session id separately; older clients used db#id.
export function resolveOpenCodeSessionRow(
  filePath: string,
  sessionId: string | undefined
): { dbPath: string; sessionId: string } | null {
  const trimmed = filePath.trim()
  if (!trimmed) {
    return null
  }
  const requestedSessionId = sessionId?.trim()
  if (!requestedSessionId) {
    const parsed = splitDbSessionPath(trimmed)
    return parsed && OPENCODE_SESSION_ID_PATTERN.test(parsed.sessionId) ? parsed : null
  }
  if (!OPENCODE_SESSION_ID_PATTERN.test(requestedSessionId)) {
    return null
  }
  const parsed = splitDbSessionPath(trimmed)
  if (parsed && /^ses/i.test(parsed.sessionId)) {
    return parsed.sessionId === requestedSessionId ? parsed : null
  }
  // The scanned row stores the database path alone; a '#' may be part of a directory name.
  return { dbPath: trimmed, sessionId: requestedSessionId }
}

export async function resolveCursorSessionCwd(
  transcriptPath: string,
  signal?: AbortSignal
): Promise<string | null> {
  const meta = await readCursorChatMeta(transcriptPath, signal).catch(() => null)
  return meta?.cwd ?? (await readCursorDesktopProjectCwd(transcriptPath, signal).catch(() => null))
}

export async function resolveCursorChatMetaRemovals(
  transcriptPath: string,
  validatedRemovals: readonly AiVaultSessionDeleteRemoval[]
): Promise<AiVaultSessionDeleteRemoval[]> {
  const metaPath = await cursorChatMetaPath(transcriptPath).catch(() => undefined)
  if (!metaPath || basename(metaPath) !== 'meta.json') {
    return []
  }
  const resolvedTranscript = resolve(transcriptPath)
  const matchedProjectsRoot = validatedRemovals[0]?.roots.find((root) =>
    isPathInsideOrEqual(root, resolvedTranscript)
  )
  if (!matchedProjectsRoot) {
    return []
  }
  const chatsRoot = resolve(dirname(matchedProjectsRoot), 'chats')
  const resolvedMeta = resolve(metaPath)
  if (!isPathInsideOrEqual(chatsRoot, resolvedMeta)) {
    return []
  }
  return [{ path: resolvedMeta, kind: 'file', roots: [chatsRoot] }]
}

export function deletedAiVaultCachePaths(
  agent: AiVaultAgent | undefined,
  filePath: string,
  sessionId?: string
): string[] {
  if (agent && isAiVaultDatabaseRowAgent(agent)) {
    const row = resolveOpenCodeSessionRow(filePath, sessionId)
    const candidatePath = row ? buildOpenCodeSqliteCandidatePath(row.dbPath, row.sessionId) : null
    return candidatePath && candidatePath !== filePath ? [filePath, candidatePath] : [filePath]
  }
  const sibling = agent === 'antigravity' ? antigravitySiblingTranscriptPath(filePath) : null
  return sibling ? [filePath, sibling] : [filePath]
}
