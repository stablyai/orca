import { readdir } from 'node:fs/promises'
import { isHoldingForNewerProtocolDaemon } from './daemon-newer-protocol-hold'
import { legacyDaemonMayStillRun } from '../../launch/daemon-legacy-process-liveness'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { HistoryReader } from '../../history/restoration/history-reader'
import { PREVIOUS_DAEMON_PROTOCOL_VERSIONS } from '../../protocol/daemon-protocol-version'
import type { ListSessionsResult } from '../../protocol/daemon-rpc-contract'
import { isFileMissing } from '#shared/errors/errno-code'

export type SessionListingDaemon = {
  readonly protocolVersion: number
  listsSession(id: string): Promise<boolean | null>
}

/**
 * Whether any daemon sharing the history dir may still run the session. A daemon Orca holds no
 * adapter for (held for a newer protocol, or an older one whose socket failed) cannot answer, and
 * silence is never absence.
 */
export async function mayAnyDaemonRunSession(
  id: string,
  runtimeDir: string | null,
  daemons: readonly SessionListingDaemon[]
): Promise<boolean> {
  const asked = new Set(daemons.map((daemon) => daemon.protocolVersion))
  if (await mayUnaskedDaemonRunSessions(runtimeDir, asked)) {
    return true
  }
  const listings = await Promise.all(daemons.map((daemon) => daemon.listsSession(id)))
  return listings.some((listed) => listed !== false)
}

/** How a scan reads what it cannot see. Exit proof keeps the defaults. */
export type UnaskedDaemonScanPolicy = {
  /** A missing runtime dir holds no pid record, so no daemon: only other read failures count as may-run. */
  missingDirIsEmpty?: true
  /** Count current and newer protocols too; by default the caller's inventory already asks those. */
  everyProtocol?: true
}

async function scanUnaskedDaemonProtocols(
  runtimeDir: string,
  asked: ReadonlySet<number>,
  everyProtocol: boolean
): Promise<number[] | 'unreadable' | 'missing'> {
  let present: string[]
  try {
    // One directory read instead of a failed open per older protocol; only a present pid file can name a live daemon.
    // Async: this runs on Electron main for every exit proof, so it must not block the thread.
    present = await readdir(runtimeDir)
  } catch (error) {
    return isFileMissing(error) ? 'missing' : 'unreadable'
  }
  const older = new Set<number>(PREVIOUS_DAEMON_PROTOCOL_VERSIONS)
  const unasked = present
    .map((name) => Number(LEGACY_PID_FILE.exec(name)?.[1]))
    .filter(
      (version) =>
        (everyProtocol ? Number.isSafeInteger(version) && version > 0 : older.has(version)) &&
        !asked.has(version)
    )
  const alive = await Promise.all(
    unasked.map((version) => legacyDaemonMayStillRun(runtimeDir, version))
  )
  return unasked.filter((_, index) => alive[index])
}

/**
 * Whether a daemon outside `asked` may still run sessions: one held for a newer protocol, or an older one
 * whose process may be alive. Their sessions are in no inventory Orca can read, so absence proves nothing.
 * Only canonical `daemon-vN.pid` records count; a live daemon whose record is gone is not seen.
 */
export async function mayUnaskedDaemonRunSessions(
  runtimeDir: string | null,
  asked: ReadonlySet<number>,
  policy: UnaskedDaemonScanPolicy = {}
): Promise<boolean> {
  if (runtimeDir === null || isHoldingForNewerProtocolDaemon()) {
    return true
  }
  const live = await scanUnaskedDaemonProtocols(runtimeDir, asked, policy.everyProtocol === true)
  return live === 'missing' ? !policy.missingDirIsEmpty : live === 'unreadable' || live.length > 0
}

/** Adoptable older daemon protocols outside `asked` whose pid record indicates the process may still run. */
export async function findUnaskedOlderDaemonProtocols(
  runtimeDir: string | null,
  asked: ReadonlySet<number>
): Promise<number[]> {
  const live = runtimeDir ? await scanUnaskedDaemonProtocols(runtimeDir, asked, false) : null
  return Array.isArray(live) ? live : []
}

const LEGACY_PID_FILE = /^daemon-v(\d+)\.pid$/

/** Whether a daemon lists the session at all, alive or not; null when it can't answer. */
export async function readDaemonSessionListing(
  client: Pick<DaemonClient, 'isConnected' | 'request'>,
  id: string,
  timeoutMs: number
): Promise<boolean | null> {
  // Never start or respawn a daemon just to list it: unconnected cannot answer.
  if (!client.isConnected()) {
    return null
  }
  try {
    const { sessions } = await client.request<ListSessionsResult>(
      'listSessions',
      undefined,
      timeoutMs
    )
    return sessions.some((session) => session.sessionId === id)
  } catch {
    return null
  }
}

/** A close found no session: true when its history is unended and no daemon may still run it. */
export async function isUnlistedLostSession(
  id: string,
  historyReader: Pick<HistoryReader, 'probeRestorableHistoryAsync'> | null,
  runtimeDir: string | null,
  daemons: readonly SessionListingDaemon[]
): Promise<boolean> {
  return (
    (await historyReader?.probeRestorableHistoryAsync(id))?.status === 'restorable' &&
    !(await mayAnyDaemonRunSession(id, runtimeDir, daemons))
  )
}
