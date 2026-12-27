import { readTranscriptLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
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
    const lines = readTranscriptLines(
      openTranscriptReadStream(indexPath, { encoding: 'utf-8' }, 'scan')
    )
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
