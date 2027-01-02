import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, realpath, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  ackFileName,
  acksDir,
  bundleCoordinationDir,
  bundleInfoPlistPath,
  formatBundleIdentity,
  isLiveRegistration,
  macAppBundleOf,
  isProcessAlive,
  parkRecordPath,
  parseServeParkRecord,
  parseServeSupervisorRegistration,
  supervisorsDir,
  SERVE_COMMIT_DEADLINE_MS,
  SERVE_PARK_ACK_WAIT_MS,
  SERVE_PARK_DEADLINE_MS,
  type ServeParkRecord,
  type ServeSupervisorRegistration
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'

export type ServeInstallParkResult =
  | { kind: 'parked' }
  /** Unregistered blockers retain the existing refusal; other reasons identify uncooperative supervisors. */
  | { kind: 'refused'; reason: 'unregistered' | 'unresponsive' | 'busy'; pids: number[] }

type ParkDeps = {
  macUserDataRoot: string
  listBlockers: () => Promise<number[]>
  /** Automatic idle restarts hold instead of stopping registered serve supervisors. */
  allowParkSupervisors?: boolean
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  ackWaitMs?: number
}

const ACK_POLL_MS = 500

/** The attempt this process parked, so commit and release find it without a second lookup. */
let activePark: { dir: string; record: ServeParkRecord } | null = null

async function writeRecordDurably(dir: string, record: ServeParkRecord): Promise<void> {
  const target = parkRecordPath(dir)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const temporary = `${target}.${process.pid}.tmp`
  const handle = await open(temporary, 'w', 0o600)
  try {
    await handle.writeFile(JSON.stringify(record))
    // Supervisors trust this record after installer exit and across system crashes; fsync before acknowledgement.
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, target)
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

async function liveRegistrations(dir: string, now: number): Promise<ServeSupervisorRegistration[]> {
  let names: string[]
  try {
    names = await readdir(supervisorsDir(dir))
  } catch {
    return []
  }
  const registrations = await Promise.all(
    names
      .filter((name) => name.endsWith('.json'))
      .map(async (name) =>
        parseServeSupervisorRegistration(await readJson(join(supervisorsDir(dir), name)))
      )
  )
  return registrations.filter(
    (entry): entry is ServeSupervisorRegistration =>
      entry !== null && isLiveRegistration(entry, now) && isProcessAlive(entry.pid)
  )
}

async function readBundleIdentity(bundle: string): Promise<string> {
  try {
    return formatBundleIdentity(await stat(bundleInfoPlistPath(bundle)))
  } catch {
    return formatBundleIdentity(null)
  }
}

/** Park registered serve supervisors before desktop install; refuse other blockers. */
export async function parkServeSupervisorsForInstall(
  executable: string,
  blockers: number[],
  deps: ParkDeps
): Promise<ServeInstallParkResult> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  const allowParkSupervisors = deps.allowParkSupervisors ?? true
  const appBundle = macAppBundleOf(executable)
  if (!appBundle) {
    // Supervisors never register outside an .app, so there is nothing to park.
    return blockers.length > 0
      ? { kind: 'refused', reason: 'unregistered', pids: blockers }
      : { kind: 'parked' }
  }
  let bundle: string
  try {
    bundle = await realpath(appBundle)
  } catch {
    return { kind: 'refused', reason: 'unregistered', pids: blockers }
  }
  const dir = bundleCoordinationDir(bundle, deps.macUserDataRoot)
  const registrations = await liveRegistrations(dir, now())
  const byChild = new Map<number, ServeSupervisorRegistration>()
  for (const registration of registrations) {
    if (registration.childPid !== null) {
      byChild.set(registration.childPid, registration)
    }
  }
  const unregistered = blockers.filter((pid) => !byChild.has(pid))
  if (unregistered.length > 0) {
    return { kind: 'refused', reason: 'unregistered', pids: unregistered }
  }
  if (!allowParkSupervisors && (blockers.length > 0 || registrations.length > 0)) {
    const supervisorBlockers = [
      ...new Set([...blockers, ...registrations.map((entry) => entry.childPid ?? entry.pid)])
    ]
    return { kind: 'refused', reason: 'busy', pids: supervisorBlockers }
  }
  const existing = parseServeParkRecord(await readJson(parkRecordPath(dir)))
  if (
    existing &&
    existing.phase === 'park' &&
    existing.installerPid !== process.pid &&
    isProcessAlive(existing.installerPid) &&
    now() < existing.parkDeadlineAt
  ) {
    return { kind: 'refused', reason: 'busy', pids: [existing.installerPid] }
  }
  const supervisorPids = [...new Set(blockers.flatMap((pid) => byChild.get(pid)?.pid ?? []))]
  const createdAt = now()
  const record: ServeParkRecord = {
    schemaVersion: 1,
    attemptId: randomUUID(),
    installerPid: process.pid,
    phase: 'park',
    createdAt,
    parkDeadlineAt: createdAt + SERVE_PARK_DEADLINE_MS,
    commitDeadlineAt: null,
    bundleBefore: await readBundleIdentity(bundle),
    supervisorPids,
    ...(!allowParkSupervisors ? { blockNewOnly: true } : {})
  }
  await writeRecordDurably(dir, record)
  activePark = { dir, record }

  // Store-load barrier for automatic idle restarts: park.json is now durable on disk (blocking new launches),
  // so rechecking registrations and blockers catches any supervisor/child that started before the write.
  if (!allowParkSupervisors) {
    const postWriteRegistrations = await liveRegistrations(dir, now())
    const postWriteBlockers = await deps.listBlockers().catch(() => null)
    if (
      postWriteRegistrations.length > 0 ||
      postWriteBlockers === null ||
      postWriteBlockers.length > 0
    ) {
      await releaseServeSupervisorPark()
      const racingPids = [
        ...new Set([
          ...(postWriteBlockers ?? []),
          ...postWriteRegistrations.map((entry) => entry.childPid ?? entry.pid)
        ])
      ]
      return {
        kind: 'refused',
        reason:
          postWriteRegistrations.length === 0 && (postWriteBlockers?.length ?? 0) > 0
            ? 'unregistered'
            : 'busy',
        pids: racingPids.length > 0 ? racingPids : [process.pid]
      }
    }
    return { kind: 'parked' }
  }

  const deadline = createdAt + (deps.ackWaitMs ?? SERVE_PARK_ACK_WAIT_MS)
  let missing = supervisorPids
  while (now() < deadline) {
    let acked: string[]
    try {
      acked = await readdir(acksDir(dir))
    } catch {
      acked = []
    }
    missing = supervisorPids.filter(
      (pid) =>
        !acked.includes(ackFileName(record.attemptId, pid)) &&
        // A supervisor that died while parking no longer blocks anything.
        isProcessAlive(pid)
    )
    if (missing.length === 0) {
      const remaining = await deps.listBlockers().catch(() => blockers)
      if (remaining.length === 0) {
        return { kind: 'parked' }
      }
      missing = remaining
    }
    await sleep(ACK_POLL_MS)
  }
  await releaseServeSupervisorPark()
  return { kind: 'refused', reason: 'unresponsive', pids: missing }
}

/** Margin so a supervisor polling at the park deadline cannot resume while commit is written. */
const COMMIT_DEADLINE_MARGIN_MS = 5_000

type ServeSupervisorParkCommitRefusalReason = 'probe_failed' | 'running_instances' | 'expired'

/** Commit refused before native install because the final blocker check failed, found a late blocker, or expired. */
export class ServeSupervisorParkCommitRefusedError extends Error {
  constructor(
    readonly reason: ServeSupervisorParkCommitRefusalReason,
    message: string,
    readonly pids: readonly number[] = []
  ) {
    super(message)
    this.name = 'ServeSupervisorParkCommitRefusedError'
  }
}

export type DesktopRestartCommitMetadata = {
  sourceVersion: string
  targetVersion: string
  userDataDir?: string
}

/** Right before the native install: from here supervisors wait for the bundle to change. */
export async function commitServeSupervisorPark(
  listBlockers: () => Promise<number[]>,
  now: () => number = Date.now,
  desktopRestart?: DesktopRestartCommitMetadata
): Promise<void> {
  if (!activePark) {
    return
  }
  // Re-list: a server started after acknowledgements would block ShipIt.
  const blockers = await listBlockers().catch(() => null)
  if (blockers === null || blockers.length > 0) {
    await releaseServeSupervisorPark()
    throw new ServeSupervisorParkCommitRefusedError(
      blockers === null ? 'probe_failed' : 'running_instances',
      'An Orca server started again before the install began.',
      blockers ?? []
    )
  }
  const nowMs = now()
  if (nowMs + COMMIT_DEADLINE_MARGIN_MS >= activePark.record.parkDeadlineAt) {
    // Expired holds may have restarted servers that block ShipIt; abort installation.
    await releaseServeSupervisorPark()
    throw new ServeSupervisorParkCommitRefusedError(
      'expired',
      'Paused Orca serve services resumed before the install began.'
    )
  }
  // Commit only runs after verifying zero blockers; drop blockNewOnly so late-started helpers are stopped.
  const { blockNewOnly: _blockNewOnly, ...parkRecord } = activePark.record
  const record: ServeParkRecord = {
    ...parkRecord,
    phase: 'commit',
    commitDeadlineAt: nowMs + SERVE_COMMIT_DEADLINE_MS,
    ...(desktopRestart
      ? {
          committedAt: nowMs,
          desktopRestart: true as const,
          sourceVersion: desktopRestart.sourceVersion,
          targetVersion: desktopRestart.targetVersion,
          userDataDir: desktopRestart.userDataDir
        }
      : {})
  }
  await writeRecordDurably(activePark.dir, record)
  activePark = { ...activePark, record }
}

/** Pending durable refresh write that quit teardown must flush before exit. */
let pendingCommitWrite: Promise<void> | null = null

/** Refresh desktop restart freshness when deferred macOS staging finishes right before quit. */
export function refreshDesktopRestartCommit(now: () => number = Date.now): Promise<void> {
  const park = activePark
  if (!park || park.record.phase !== 'commit' || park.record.desktopRestart !== true) {
    return Promise.resolve()
  }
  const committedAt = now()
  const record: ServeParkRecord = {
    ...park.record,
    committedAt
  }
  activePark = { ...park, record }
  const previous = pendingCommitWrite
  const write = (previous ?? Promise.resolve())
    .then(() => writeRecordDurably(park.dir, record))
    .catch(() => {
      // Existing commit record remains on disk; never reject or wedge quit teardown.
    })
  pendingCommitWrite = write
  return write
}

/** One install-on-quit commit per process; repeated will-quit passes share it. */
let quitCommit: Promise<void> | null = null

/** Install-on-quit has no park handshake: commit so running supervisors stop and new ones wait for the new bundle. */
export function commitServeSupervisorParkOnQuit(
  executable: string,
  macUserDataRoot: string,
  now: () => number = Date.now
): Promise<void> {
  quitCommit ??= writeQuitCommit(executable, macUserDataRoot, now)
  return quitCommit
}

/** Quit teardown waits on this so the process cannot exit before the record lands. */
export function pendingServeSupervisorQuitCommit(): Promise<void> {
  if (!quitCommit && !pendingCommitWrite) {
    return Promise.resolve()
  }
  return Promise.all([quitCommit, pendingCommitWrite]).then(() => undefined)
}

async function writeQuitCommit(
  executable: string,
  macUserDataRoot: string,
  now: () => number
): Promise<void> {
  const appBundle = macAppBundleOf(executable)
  if (activePark?.record.phase === 'commit' || !appBundle) {
    return
  }
  try {
    const bundle = await realpath(appBundle)
    const createdAt = now()
    const record: ServeParkRecord = {
      schemaVersion: 1,
      attemptId: randomUUID(),
      installerPid: process.pid,
      phase: 'commit',
      createdAt,
      parkDeadlineAt: createdAt,
      commitDeadlineAt: createdAt + SERVE_COMMIT_DEADLINE_MS,
      bundleBefore: await readBundleIdentity(bundle),
      supervisorPids: []
    }
    const dir = bundleCoordinationDir(bundle, macUserDataRoot)
    await writeRecordDurably(dir, record)
    activePark = { dir, record }
  } catch {
    // Without a record ShipIt only fails if a helper runs, as before.
  }
}

/** Any aborted install: parked supervisors resume the old bundle right away. */
export async function releaseServeSupervisorPark(): Promise<void> {
  const park = activePark
  const pendingWrite = pendingCommitWrite
  activePark = null
  quitCommit = null
  pendingCommitWrite = null
  if (!park) {
    return
  }
  await pendingWrite
  const {
    blockNewOnly: _blockNewOnly,
    committedAt: _committedAt,
    desktopRestart: _desktopRestart,
    sourceVersion: _sourceVersion,
    targetVersion: _targetVersion,
    userDataDir: _userDataDir,
    ...baseRecord
  } = park.record
  try {
    await writeRecordDurably(park.dir, { ...baseRecord, phase: 'unpark' })
  } catch {
    // The park and commit deadlines still end the hold on their own.
  }
}

export function serveInstallRefusalMessage(
  result: Extract<ServeInstallParkResult, { kind: 'refused' }>
): string {
  const pids = result.pids.slice(0, 10).join(', ')
  if (result.reason === 'unresponsive') {
    return `Background orca serve services (process IDs: ${pids}) did not pause for the update in time. Orca remains open; retry the update, or stop those services first.`
  }
  if (result.reason === 'busy') {
    return 'Another Orca window is already installing this update. Orca remains open; retry in a minute.'
  }
  return `Close the other Orca instances (process IDs: ${pids}) before installing this update. Background orca serve instances also need to stop. Orca remains open; retry the update after closing them.`
}
