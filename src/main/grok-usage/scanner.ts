import { readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute } from 'node:path'
import { resolveGrokSessionsDir } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { grokSessionCwd } from '../ai-vault/scanners/grok/grok-session-cwd'
import { discoverGrokSessions, type GrokSessionLog } from './grok-session-log-discovery'
import { readGrokUpdates, reconcileGrokTurns } from './grok-usage-record-parser'
import type { GrokUsagePersistedFile } from './types'

function bucketCwd(path: string): string | null {
  try {
    const cwd = decodeURIComponent(basename(dirname(path)))
    return isAbsolute(cwd) ? cwd : null
  } catch {
    return null
  }
}

async function parseSession(log: GrokSessionLog): Promise<GrokUsagePersistedFile> {
  const { path, mtimeMs, fingerprint, summary, updates, usage } = log
  let failure: unknown
  function unreadable(error: unknown): null {
    failure = error
    return null
  }
  const metadata =
    summary && parseJsonObject((await readFile(summary.path, 'utf8').catch(unreadable)) ?? '')
  const cwd = (metadata && grokSessionCwd(metadata)) ?? bucketCwd(path)
  const rows = updates && (await readGrokUpdates(updates.path, log.sessionId).catch(unreadable))
  const document =
    usage && parseJsonObject((await readFile(usage.path, 'utf8').catch(unreadable)) ?? '')
  const turns = reconcileGrokTurns(rows ?? [], document, usage?.mtimeMs ?? mtimeMs)
  if (failure && !turns.length) {
    throw failure
  }
  return {
    path,
    // Retry an unreadable sibling even when its metadata hasn't changed.
    mtimeMs: failure ? -1 : mtimeMs,
    fingerprint,
    cwd,
    turns
  }
}

export async function scanGrokUsageFiles(
  previousProcessedFiles: GrokUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  sessionsDir = resolveGrokSessionsDir()
) {
  const previous = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const processedFiles: GrokUsagePersistedFile[] = []
  const owners = new Map<string, GrokUsagePersistedFile>()
  let failure: string | undefined
  function recordFailure(error: unknown): void {
    failure = errnoCodeOrUnknown(error)
  }
  try {
    for await (const log of discoverGrokSessions(sessionsDir, recordFailure)) {
      let file = previous.get(log.path)
      if (!file || file.mtimeMs !== log.mtimeMs || file.fingerprint !== log.fingerprint) {
        try {
          file = await parseSession(log)
        } catch (error) {
          recordFailure(error)
          continue
        } finally {
          onFilesScanned?.(1)
        }
      }
      processedFiles.push(file)
      // Only complete reads can own a session. Prefer the most complete copy across buckets.
      const owner = owners.get(log.sessionId)
      if (
        !owner ||
        file.turns.length > owner.turns.length ||
        (file.turns.length === owner.turns.length && file.mtimeMs > owner.mtimeMs)
      ) {
        owners.set(log.sessionId, file)
      }
    }
  } catch (error) {
    throw new Error(`Could not list Grok sessions (${errnoCodeOrUnknown(error)}).`)
  }
  if (failure && !owners.size) {
    throw new Error(`Could not read Grok usage (${failure}).`)
  }

  return { processedFiles, owners }
}
