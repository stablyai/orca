import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { resolveAbsoluteDirOverride } from '../../../../shared/file-access/absolute-dir-override'
import {
  openTranscriptReadStream,
  wslGatedStat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { KimiSessionIndexCache } from './session-scanner-kimi-index-cache'

export function resolveKimiSessionsDir(override?: string): string {
  if (override?.trim()) {
    return override.trim()
  }
  const home = resolveAbsoluteDirOverride(process.env.KIMI_CODE_HOME, join(homedir(), '.kimi-code'))
  return join(home, 'sessions')
}

// Keep the session_ directory prefix: kimi --session expects it as part of the ID.
export function kimiSessionIdFromStatePath(statePath: string): string {
  return basename(dirname(statePath))
}

// Derive the index from the discovered layout rather than trusting paths embedded in state.json.
export function kimiSessionIndexPathFromStatePath(statePath: string): string {
  const sessionDir = dirname(statePath)
  const workspaceDir = dirname(sessionDir)
  const sessionsDir = dirname(workspaceDir)
  const home = dirname(sessionsDir)
  return join(home, 'session_index.jsonl')
}

// Resolve the root main agent from state; use agents/main when no matching agent is recorded.
export function kimiPrimaryAgentWirePath(
  statePath: string,
  stateRecord: Record<string, unknown> | null
): string {
  const agents = asRecord(stateRecord?.agents)
  let primaryId = 'main'
  if (agents) {
    for (const [id, value] of Object.entries(agents)) {
      const record = asRecord(value)
      if (record?.type === 'main' && record.parentAgentId == null) {
        primaryId = id
        break
      }
    }
  }
  return join(dirname(statePath), 'agents', primaryId, 'wire.jsonl')
}

/** The session folder a wire transcript belongs to: `<session dir>/agents/<agent>/wire.jsonl`. */
export function kimiSessionDirFromWirePath(wirePath: string): string {
  return dirname(dirname(dirname(wirePath)))
}

/** The folder Kimi's session index records for the session a wire transcript belongs to: the
 *  folder Session History lists it under. */
export async function readKimiWireSessionWorkDir(wirePath: string): Promise<string | null> {
  const sessionDir = kimiSessionDirFromWirePath(wirePath)
  const workDirs = await readKimiWorkDirBySessionId(
    kimiSessionIndexPathFromStatePath(join(sessionDir, 'state.json'))
  )
  return workDirs.get(basename(sessionDir)) ?? null
}

// Share parsed indexes by path and file identity; one home can hold many sessions.
const workDirCacheByIndexPath = new KimiSessionIndexCache<Map<string, KimiSessionIndexEntry>>()

export function clearKimiSessionIndexCache(): void {
  workDirCacheByIndexPath.clear()
}

export async function readKimiWorkDirBySessionId(
  indexPath: string,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const { map } = await readKimiSessionIndexEntries(indexPath, signal)
  return map
}

/** Session id to the disk folder plus recorded work directory; a `sessionDir` line wins over a
 *  `workDir`-derived folder because Kimi Web sessions live outside the `wd_` scheme. */
export type KimiSessionIndexEntries = { map: Map<string, string>; workDirs: Map<string, string> }

// The disk folder a session lives under, the indexed work directory, and whether a deletion
// tombstone retired it.
export type KimiSessionIndexEntry = {
  folder: string | null
  workDir: string | null
  deleted: boolean
}

export async function readKimiSessionIndexEntries(
  indexPath: string,
  signal?: AbortSignal
): Promise<KimiSessionIndexEntries> {
  const { entries } = await readKimiSessionIndexEntriesById(indexPath, signal)
  const map = new Map<string, string>()
  const workDirs = new Map<string, string>()
  for (const [sessionId, entry] of entries) {
    if (entry.folder) {
      map.set(sessionId, entry.folder)
    }
    if (entry.workDir) {
      workDirs.set(sessionId, entry.workDir)
    }
  }
  return { map, workDirs }
}

async function readKimiSessionIndexEntriesById(
  indexPath: string,
  signal?: AbortSignal
): Promise<{ entries: Map<string, KimiSessionIndexEntry> }> {
  const generation = workDirCacheByIndexPath.beginRead()
  let identity: Awaited<ReturnType<typeof wslGatedStat>>
  try {
    identity = await waitForAiVaultScan(wslGatedStat(indexPath, 'scan', signal), signal)
  } catch {
    throwIfAiVaultScanCancelled(signal)
    // Failed index stats leave sessions listed without cwd; discard cached enrichment for retry.
    workDirCacheByIndexPath.delete(indexPath, generation)
    return { entries: new Map() }
  }

  return {
    entries: await waitForAiVaultScan(
      workDirCacheByIndexPath.get(
        indexPath,
        {
          changeTimeMs: identity.ctimeMs,
          mtimeMs: identity.mtimeMs,
          sizeBytes: identity.size
        },
        generation,
        () =>
          parseKimiSessionIndex(indexPath).then(({ entries, refused }) => {
            // Evict inside the shared loader so every concurrent caller retries refused reads without a signature change.
            if (refused) {
              workDirCacheByIndexPath.delete(indexPath, generation)
            }
            return entries
          })
      ),
      signal
    )
  }
}

/** Kimi's folder name for a work directory: `wd_<slug>_<path hash>`. */
function kimiWorkDirFolder(workDir: string): string {
  const normalized = workDir.replaceAll('\\', '/').replace(/\/+$/, '')
  const trimmed = (value: string) => value.replace(/^-+|-+$/g, '')
  const slug = trimmed(
    trimmed(
      (normalized.split('/').pop() ?? normalized).toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
    ).slice(0, 40)
  )
  const name = slug === '' || slug === '.' || slug === '..' ? 'workspace' : slug
  return `wd_${name}_${createHash('sha256').update(normalized).digest('hex').slice(0, 12)}`
}

async function parseKimiSessionIndex(indexPath: string): Promise<{
  entries: Map<string, KimiSessionIndexEntry>
  refused: boolean
}> {
  const entries = new Map<string, KimiSessionIndexEntry>()
  // Share partial results after read failure so one broken index does not hide every session under its home.
  try {
    const lines = createInterface({
      input: openTranscriptReadStream(indexPath, { encoding: 'utf-8' }, 'scan'),
      crlfDelay: Infinity
    })
    for await (const line of lines) {
      if (!line.trim()) {
        continue
      }
      let record: Record<string, unknown> | null
      try {
        record = asRecord(JSON.parse(line) as unknown)
      } catch {
        continue
      }
      const sessionId = extractString(record?.sessionId)
      if (!sessionId) {
        continue
      }
      // Deleted sessions keep their create line; nothing of them stays on disk to resolve.
      if (record?.deleted === true) {
        entries.set(sessionId, { folder: null, workDir: null, deleted: true })
        continue
      }
      const entry = entries.get(sessionId) ?? { folder: null, workDir: null, deleted: false }
      const workDir = extractString(record?.workDir)
      if (workDir) {
        entry.workDir = workDir
        // Later lines win so a resumed session reflects its most recent workDir.
        entry.folder ??= kimiWorkDirFolder(workDir)
      }
      const sessionDir = extractString(record?.sessionDir)
      if (sessionDir) {
        entry.folder = sessionDir
      }
      entries.set(sessionId, entry)
    }
  } catch (error) {
    return { entries, refused: error instanceof WslTranscriptFsError }
  }
  return { entries, refused: false }
}
