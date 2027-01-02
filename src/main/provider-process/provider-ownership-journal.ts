import { constants, accessSync, lstatSync, mkdirSync } from 'node:fs'
import { mkdir, lstat, open, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { profileStateAccessBootIdentity } from '../persistence/profile-state/access/profile-state-access-identity'
import { readPosixProcessRow, providerOwnerPidAbsent } from './provider-process-row-read'
import { proveProviderOwnershipBeforeLaunch } from './provider-ownership-launch-proof'
import {
  sweepOrphanedProviderGroup,
  providerGroupAbsent,
  providerOwnershipAbsent,
  type ProviderGroupIdentity
} from './provider-group-orphan-guard'
import { PROVIDER_GROUP_REAP_TIMEOUT_MS } from './provider-process-supervisor'
import { terminateProviderFaultDescendants } from './provider-fault-ownership'
import { openDirectory } from '#shared/open-directory'
import { isFileMissing } from '#shared/errors/errno-code'
import { isRecord } from '#shared/validation/record'

type ProcessRowRecord = {
  pid: number
  ppid: number
  pgid: number
  startedAt: string
  startResolution: 'clock-tick' | 'microsecond' | 'second'
}

type ProviderOwnershipRecord = {
  version: 1
  nonce: string
  hostname: string
  statePath: string
  bootId: string
  owner: ProcessRowRecord
  leader: ProcessRowRecord
  watcher: ProcessRowRecord
  pgid: number
}

// Same as zod's uuid(): RFC 9562 versions and variant in either case, or the nil and lower-case max UUIDs.
const UUID_PATTERN =
  /^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|0{8}-(?:0{4}-){3}0{12}|f{8}-(?:f{4}-){3}f{12})$/

// zod counts code points, not UTF-16 units.
function fitsCodePoints(value: string, maximum: number): boolean {
  return value.length <= maximum || Array.from(value).length <= maximum
}

function parseProcessRowRecord(value: unknown): ProcessRowRecord | null {
  if (!isRecord(value)) {
    return null
  }
  const { pid, ppid, pgid, startedAt, startResolution } = value
  if (
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid < 2 ||
    typeof ppid !== 'number' ||
    !Number.isSafeInteger(ppid) ||
    ppid < 0 ||
    typeof pgid !== 'number' ||
    !Number.isSafeInteger(pgid) ||
    pgid < 1 ||
    typeof startedAt !== 'string' ||
    startedAt.length < 1 ||
    !fitsCodePoints(startedAt, 255) ||
    (startResolution !== 'clock-tick' &&
      startResolution !== 'microsecond' &&
      startResolution !== 'second')
  ) {
    return null
  }
  return { pid, ppid, pgid, startedAt, startResolution }
}

function parseProviderOwnershipRecord(value: unknown): ProviderOwnershipRecord | null {
  if (!isRecord(value)) {
    return null
  }
  const { version, nonce, hostname: host, statePath, bootId, pgid } = value
  if (
    version !== 1 ||
    typeof nonce !== 'string' ||
    !UUID_PATTERN.test(nonce) ||
    typeof host !== 'string' ||
    !fitsCodePoints(host, 255) ||
    typeof statePath !== 'string' ||
    !fitsCodePoints(statePath, 4096) ||
    typeof bootId !== 'string' ||
    bootId.length < 1 ||
    !fitsCodePoints(bootId, 255) ||
    typeof pgid !== 'number' ||
    !Number.isSafeInteger(pgid) ||
    pgid < 2
  ) {
    return null
  }
  const owner = parseProcessRowRecord(value.owner)
  const leader = parseProcessRowRecord(value.leader)
  const watcher = parseProcessRowRecord(value.watcher)
  if (!owner || !leader || !watcher) {
    return null
  }
  return { version: 1, nonce, hostname: host, statePath, bootId, owner, leader, watcher, pgid }
}
const startups = new Map<string, Promise<void>>()
const inFlight = new Map<string, { createIfMissing: boolean; promise: Promise<boolean> }>()
const BOOT_ID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const MAX_RECORD_BYTES = 16_384
const availableDirectories = new Map<string, string | null>()

let installedDirectory: string | null = null

/** The terminal daemon owns its relayed agents, so it journals them beside its own runtime state. */
export function installProviderOwnershipDirectory(directory: string): void {
  installedDirectory = directory
}

export function providerOwnershipDirectory(): string {
  return installedDirectory ?? join(getAppEnvironment().getPath('userData'), 'provider-processes')
}

/** This synchronous launch seam checks host capability once, never once per chat. */
export function providerOwnershipBootId(): string | null {
  const directory = providerOwnershipDirectory()
  const previous = availableDirectories.get(directory)
  if (previous !== undefined) {
    return previous
  }
  let available: string | null = null
  try {
    const bootId = profileStateAccessBootIdentity()
    if (bootId && BOOT_ID_PATTERN.test(bootId)) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      const info = lstatSync(directory)
      accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK)
      available =
        info.isDirectory() &&
        (info.mode & 0o077) === 0 &&
        (!process.getuid || info.uid === process.getuid())
          ? bootId
          : null
    }
  } catch {}
  availableDirectories.set(directory, available)
  return available
}

export async function waitForProviderGroupReap(
  pgid: number,
  timeoutMs = PROVIDER_GROUP_REAP_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) {
    return false
  }
  const deadline = performance.now() + timeoutMs
  while (!providerGroupAbsent(pgid)) {
    if (signal?.aborted || performance.now() >= deadline) {
      return false
    }
    try {
      await delay(25, undefined, { signal })
    } catch {
      return false
    }
  }
  return !signal?.aborted
}

export async function waitForProviderOwnershipReap(
  identity: ProviderGroupIdentity,
  timeoutMs = PROVIDER_GROUP_REAP_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<boolean> {
  const proof = new AbortController()
  const abort = (): void => proof.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) {
    proof.abort()
  }
  const timer = setTimeout(() => proof.abort(), timeoutMs)
  const deadline = performance.now() + timeoutMs
  try {
    if (
      !(await waitForProviderGroupReap(identity.pgid, timeoutMs, proof.signal)) ||
      proof.signal.aborted
    ) {
      return false
    }
    // The watcher stops the CLI's detached tools after the group and exits by itself; killing it
    // here could strand them, so an unfinished watcher just keeps the record for a later pass.
    return (
      !proof.signal.aborted &&
      (await waitForProviderGroupReap(
        identity.watcher.pgid,
        Math.max(0, deadline - performance.now()),
        proof.signal
      ))
    )
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

async function assertPrivateOwnershipDir(directory: string): Promise<void> {
  const info = await lstat(directory)
  if (
    !info.isDirectory() ||
    (info.mode & 0o077) !== 0 ||
    (process.getuid && info.uid !== process.getuid())
  ) {
    throw new Error('Provider ownership directory is not private')
  }
}

async function ensurePrivateOwnershipDir(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await assertPrivateOwnershipDir(directory)
}

async function runOwnershipScan(
  path: string,
  bootId: string,
  createIfMissing: boolean
): Promise<boolean> {
  const existing = inFlight.get(path)
  if (existing) {
    if (!createIfMissing || existing.createIfMissing) {
      return existing.promise
    }
    // Propagate non-ENOENT failures from the in-flight sweep, then ensure the private dir exists.
    await existing.promise
    await ensurePrivateOwnershipDir(path)
    return false
  }
  const promise = scanOwnership(path, bootId, createIfMissing).finally(() => {
    if (inFlight.get(path)?.promise === promise) {
      inFlight.delete(path)
    }
  })
  inFlight.set(path, { createIfMissing, promise })
  return promise
}

export function recoverProviderOwnership(directory: string, bootId: string): Promise<void> {
  const path = resolve(directory)
  let startup = startups.get(path)
  if (!startup) {
    startup = runOwnershipScan(path, bootId, true)
      .then(() => undefined)
      .catch((error) => {
        startups.delete(path)
        throw error
      })
    startups.set(path, startup)
  }
  return startup
}

/** Re-scans a private ownership journal without creating missing folders or memoizing completion. */
export function sweepOrphanedProviderOwnership(
  directory: string,
  bootId: string
): Promise<boolean> {
  if (!BOOT_ID_PATTERN.test(bootId)) {
    return Promise.resolve(false)
  }
  return runOwnershipScan(resolve(directory), bootId, false)
}

async function scanOwnership(
  directory: string,
  bootId: string,
  createIfMissing = true
): Promise<boolean> {
  if (createIfMissing) {
    await ensurePrivateOwnershipDir(directory)
  } else {
    try {
      await assertPrivateOwnershipDir(directory)
    } catch (error) {
      if (isFileMissing(error)) {
        return false
      }
      throw error
    }
  }
  let dir: Awaited<ReturnType<typeof openDirectory>>
  try {
    dir = await openDirectory(directory)
  } catch (error) {
    if (!createIfMissing && isFileMissing(error)) {
      return false
    }
    throw error
  }
  const owners = new Map<string, ReturnType<typeof readPosixProcessRow>>()
  const localHostname = hostname()
  let sweptCount = 0
  for await (const entry of dir) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue
    }
    const path = join(directory, entry.name)
    const record = await readRecord(path)
    if (!record || record.statePath !== directory) {
      continue
    }
    if (record.bootId !== bootId) {
      if (record.hostname === localHostname) {
        await unlink(path).catch(() => {})
      }
      continue
    }
    if (
      record.leader.pid !== record.pgid ||
      record.leader.pgid !== record.pgid ||
      record.watcher.pgid !== record.watcher.pid
    ) {
      continue
    }
    const ownerKey = `${record.owner.pid}:${record.owner.startResolution}`
    let ownerRead = owners.get(ownerKey)
    if (!ownerRead) {
      ownerRead = readPosixProcessRow(record.owner.pid, record.owner.startResolution).then((row) =>
        row === null && !providerOwnerPidAbsent(record.owner.pid) ? 'unverifiable' : row
      )
      owners.set(ownerKey, ownerRead)
    }
    const owner = await ownerRead
    if (
      owner === 'unverifiable' ||
      (owner &&
        (record.owner.startResolution !== owner.startResolution ||
          record.owner.startedAt === owner.startedAt))
    ) {
      continue
    }
    const leader = await readPosixProcessRow(record.leader.pid, record.leader.startResolution)
    const originalLeaderGone =
      leader === null
        ? providerOwnerPidAbsent(record.leader.pid)
        : leader !== 'unverifiable' &&
          leader.startResolution === record.leader.startResolution &&
          leader.startedAt !== record.leader.startedAt
    // A gone anchor cannot recover detached ancestry; this is not a descendant-exit verdict.
    const descendants = originalLeaderGone
      ? undefined
      : await terminateProviderFaultDescendants(record)
    const swept = await sweepOrphanedProviderGroup(record)
    if (
      (swept === 'absent' || swept === 'killed') &&
      (await waitForProviderOwnershipReap(record)) &&
      (originalLeaderGone || descendants === 'exited')
    ) {
      await unlink(path).catch(() => {})
      if (swept === 'killed') {
        sweptCount += 1
      }
    }
  }
  return sweptCount > 0
}

async function readRecord(path: string): Promise<ProviderOwnershipRecord | null> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const info = await file.stat()
      if (
        !info.isFile() ||
        info.size > MAX_RECORD_BYTES ||
        (info.mode & 0o077) !== 0 ||
        (process.getuid && info.uid !== process.getuid())
      ) {
        return null
      }
      const buffer = Buffer.alloc(info.size + 1)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      if (bytesRead > info.size) {
        return null
      }
      return parseProviderOwnershipRecord(JSON.parse(buffer.toString('utf8', 0, bytesRead)))
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}

export async function publishProviderOwnership(
  directory: string,
  bootId: string,
  leaderPid: number,
  watcherPid: number,
  parentPid = process.pid
) {
  await recoverProviderOwnership(directory, bootId)
  const { owner, leader, watcher } = await proveProviderOwnershipBeforeLaunch(
    leaderPid,
    watcherPid,
    parentPid
  )
  const identity: ProviderGroupIdentity = { leader, watcher, pgid: leaderPid }
  const nonce = randomUUID()
  const path = join(directory, `${nonce}.json`)
  const pending = `${path}.pending`
  const record = {
    version: 1,
    nonce,
    hostname: hostname(),
    statePath: resolve(directory),
    bootId,
    owner,
    ...identity
  }
  const file = await open(pending, 'wx', 0o600)
  try {
    try {
      await file.writeFile(JSON.stringify(record))
    } finally {
      await file.close()
    }
    await rename(pending, path)
  } catch (error) {
    await unlink(pending).catch(() => {})
    throw error
  }
  return {
    identity,
    remove: async () => {
      if (providerOwnershipAbsent(identity)) {
        await unlink(path).catch(() => {})
      }
    },
    removeAfterNativeExit: () => unlink(path).catch(() => {})
  }
}
