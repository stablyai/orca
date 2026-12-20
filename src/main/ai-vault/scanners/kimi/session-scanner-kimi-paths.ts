import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { parseJsonObject } from '../../parsing/session-json-object'
import { MAX_SESSION_TRANSCRIPT_RECORD_BYTES } from '../../transcripts/session-transcript-record-budget'
import { resolveAbsoluteDirOverride } from '../../../../shared/file-access/absolute-dir-override'
import {
  openTranscriptReadStream,
  readTranscriptSlice,
  wslGatedStat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { transcriptFileStamp } from '../../../native-chat/transcript-filesystem/transcript-file-open'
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

function isKimiAgentId(id: string): boolean {
  if (!id || id === '.' || id === '..' || id.includes('\0') || basename(id) !== id) {
    return false
  }
  return process.platform !== 'win32' || (!id.includes(':') && !/[. ]$/.test(id))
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
      if (record?.type === 'main' && record.parentAgentId == null && isKimiAgentId(id)) {
        primaryId = id
        break
      }
    }
  }
  return join(dirname(statePath), 'agents', primaryId, 'wire.jsonl')
}

/** Kimi v2 appends turns to its primary wire without necessarily touching state.json. */
export async function kimiSessionRevision(
  statePath: string,
  sizeBytes: number,
  signal?: AbortSignal
): Promise<{ manifestDigest: string; contentRevision?: number; wireStamp?: string } | undefined> {
  // Limit discovery work, leaving unusually large manifests to the normal parser.
  if (sizeBytes > MAX_SESSION_TRANSCRIPT_RECORD_BYTES) {
    return undefined
  }
  let manifestDigest: string | undefined
  try {
    const bytes = await readTranscriptSlice(statePath, 0, sizeBytes + 1, 'scan', signal)
    if (bytes.length !== sizeBytes) {
      return undefined
    }
    const text = bytes.toString('utf-8')
    const state = parseJsonObject(text)
    if (state?.version !== 2) {
      return undefined
    }
    const hash = createHash('sha256').update(text)
    manifestDigest = hash.copy().digest('hex')
    const wire = kimiPrimaryAgentWirePath(statePath, state)
    const stat = await wslGatedStat(wire, 'scan', signal)
    const wireStamp = transcriptFileStamp(stat)
    const contentRevision = hash.update(wireStamp).digest().readUIntBE(0, 6)
    return { manifestDigest, contentRevision, wireStamp }
  } catch {
    throwIfAiVaultScanCancelled(signal)
    // Even when the wire is unavailable a changed manifest invalidates an old preview.
    return manifestDigest === undefined ? undefined : { manifestDigest }
  }
}

/** The session folder a wire transcript belongs to: `<session dir>/agents/<agent>/wire.jsonl`. */
export function kimiSessionDirFromWirePath(wirePath: string): string {
  return dirname(dirname(dirname(wirePath)))
}

/** The folder Kimi's session index records for the session a wire transcript belongs to: the
 *  folder Session History lists it under. */
export async function readKimiWireSessionWorkDir(wirePath: string): Promise<string | null> {
  const sessionDir = kimiSessionDirFromWirePath(wirePath)
  const entries = await readKimiSessionIndex(
    kimiSessionIndexPathFromStatePath(join(sessionDir, 'state.json'))
  )
  return entries.get(basename(sessionDir))?.workDir ?? null
}

/** Kimi's append-only session index records each session's work directory and absolute folder. */
export type KimiSessionIndexEntry = { workDir: string; sessionDir: string | null }

// Share parsed indexes by path and file identity; one home can hold many sessions.
const sessionIndexCacheByPath = new KimiSessionIndexCache<Map<string, KimiSessionIndexEntry>>()

export function clearKimiSessionIndexCache(): void {
  sessionIndexCacheByPath.clear()
}

export async function readKimiSessionIndex(
  indexPath: string,
  signal?: AbortSignal
): Promise<Map<string, KimiSessionIndexEntry>> {
  const generation = sessionIndexCacheByPath.beginRead()
  let identity: Awaited<ReturnType<typeof wslGatedStat>>
  try {
    identity = await waitForAiVaultScan(wslGatedStat(indexPath, 'scan', signal), signal)
  } catch {
    throwIfAiVaultScanCancelled(signal)
    // Failed index stats leave sessions listed without cwd; discard cached enrichment for retry.
    sessionIndexCacheByPath.delete(indexPath, generation)
    return new Map()
  }

  return waitForAiVaultScan(
    sessionIndexCacheByPath.get(
      indexPath,
      {
        changeTimeMs: identity.ctimeMs,
        mtimeMs: identity.mtimeMs,
        sizeBytes: identity.size
      },
      generation,
      () =>
        parseKimiSessionIndex(indexPath).then(({ map, refused }) => {
          // Evict inside the shared loader so every concurrent caller retries refused reads without a signature change.
          if (refused) {
            sessionIndexCacheByPath.delete(indexPath, generation)
          }
          return map
        })
    ),
    signal
  )
}

async function parseKimiSessionIndex(
  indexPath: string
): Promise<{ map: Map<string, KimiSessionIndexEntry>; refused: boolean }> {
  const map = new Map<string, KimiSessionIndexEntry>()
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
      const workDir = extractString(record?.workDir)
      const sessionDir = extractString(record?.sessionDir)
      if (sessionId && workDir) {
        // Later lines win so a resumed session reflects its most recent workDir.
        map.set(sessionId, { workDir, sessionDir })
      }
    }
  } catch (error) {
    return { map, refused: error instanceof WslTranscriptFsError }
  }
  return { map, refused: false }
}
