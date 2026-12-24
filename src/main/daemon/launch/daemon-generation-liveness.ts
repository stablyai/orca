import { readdirSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import type { ProcessLivenessVerdict } from '../endpoint/identity/daemon-incarnation-evidence-types'
import {
  parseDaemonPidFile,
  type ParsedDaemonPid
} from '../endpoint/identity/daemon-pid-file-parse'
import { inspectDaemonProcessIdentity } from '../endpoint/identity/daemon-pid-identity'
import { hasErrorCode } from '../endpoint/identity/daemon-process-inspection'
import { shortDaemonSocketDir } from '../endpoint/publication/daemon-socket-endpoint-path'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'

const PID_FILE_PATTERN = /^daemon-v(\d+)\.pid$/
// Pid records can be mid-repair; token and socket names still mark a generation.
const GENERATION_ARTIFACT_PATTERN = /^daemon-v(\d+)\.(?:pid|token|sock)$/

function namedProtocols(names: readonly string[], pattern: RegExp): number[] {
  return names
    .map((name) => Number(pattern.exec(name)?.[1]))
    .filter((version) => Number.isSafeInteger(version) && version > 0)
}

/** Names in a dir; a missing dir has none, any other failure is null. */
async function readDirNames(dir: string): Promise<string[] | null> {
  try {
    return await readdir(dir)
  } catch (error) {
    return hasErrorCode(error, 'ENOENT') ? [] : null
  }
}

/** Protocols with a pid record in this runtime dir, including ones this build cannot speak. */
export function listDaemonPidFileProtocols(runtimeDir: string): number[] {
  try {
    return namedProtocols(readdirSync(runtimeDir), PID_FILE_PATTERN)
  } catch {
    // Discovery errors leave no known pid records.
    return []
  }
}

export async function readDaemonPidFileProtocols(runtimeDir: string): Promise<number[]> {
  return namedProtocols((await readDirNames(runtimeDir)) ?? [], PID_FILE_PATTERN)
}

async function probeDaemonEndpoint(
  socketPath: string,
  /** A cancelled caller gets no second probe. */
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof probeSocketConnect>>> {
  const outcome = await probeSocketConnect(socketPath)
  if (outcome !== 'unknown') {
    return outcome
  }
  // A stalled main loop can fire timeout before the dead socket's refusal arrives.
  await new Promise<void>((resolve) => setImmediate(resolve))
  signal?.throwIfAborted()
  return probeSocketConnect(socketPath)
}

type DaemonGenerationInspection = {
  status: ProcessLivenessVerdict['status']
  /** The record that named a pid, whatever the verdict on that pid. */
  record: ParsedDaemonPid | null
}

async function inspectDaemonGeneration(
  runtimeDir: string,
  protocolVersion: number,
  /** A cancelled caller starts no fallback endpoint probe. */
  signal?: AbortSignal
): Promise<DaemonGenerationInspection> {
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const byEndpoint = async (): Promise<DaemonGenerationInspection> => {
    signal?.throwIfAborted()
    const outcome = await probeDaemonEndpoint(socketPath, signal)
    return { status: endpointIsProvenDead(outcome) ? 'exited' : 'unverifiable', record: null }
  }
  let contents: string
  try {
    contents = await readFile(getDaemonPidPath(runtimeDir, protocolVersion), 'utf8')
  } catch (error) {
    return hasErrorCode(error, 'ENOENT') ? { status: 'exited', record: null } : byEndpoint()
  }
  const parsed = parseDaemonPidFile(contents)
  // A torn or non-positive record names no daemon PID; only the endpoint can decide.
  if (!parsed || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
    return byEndpoint()
  }
  signal?.throwIfAborted()
  const identity = await inspectDaemonProcessIdentity(
    parsed.pid,
    socketPath,
    getDaemonTokenPath(runtimeDir, protocolVersion),
    parsed,
    parsed.launchSocketPath,
    parsed.launchTokenPath
  )
  if (identity === 'match') {
    return { status: 'live', record: parsed }
  }
  // The record is kept either way: a pid that cannot be read may still be this daemon.
  return identity === 'mismatch'
    ? { status: 'exited', record: parsed }
    : { ...(await byEndpoint()), record: parsed }
}

/** Inspect one daemon generation's PID and endpoint without mutating its files. */
export async function classifyDaemonGeneration(
  runtimeDir: string,
  protocolVersion: number
): Promise<ProcessLivenessVerdict['status']> {
  return (await inspectDaemonGeneration(runtimeDir, protocolVersion)).status
}

/** Generation names in the runtime dir and its relocated socket dir; null when either is unreadable. */
async function discoverDaemonProtocols(
  runtimeDir: string,
  knownProtocols: readonly number[],
  signal?: AbortSignal
): Promise<number[] | null> {
  // Unix sockets too long for the runtime dir live in a relocated one.
  const uid = process.getuid?.()
  const dirs = [runtimeDir, ...(uid === undefined ? [] : [shortDaemonSocketDir(runtimeDir, uid)])]
  const protocols = new Set(knownProtocols)
  for (const dir of dirs) {
    signal?.throwIfAborted()
    const names = await readDirNames(dir)
    if (!names) {
      // An unreadable dir could hide a generation this build does not know to probe.
      return null
    }
    namedProtocols(names, GENERATION_ARTIFACT_PATTERN).forEach((p) => protocols.add(p))
  }
  return [...protocols].sort((a, b) => a - b)
}

export type LiveDaemonGeneration = { protocolVersion: number; entryPath: string | null }

/** Live generations with the bundle each was launched from; null when any one is neither identified nor proven dead. */
export async function listLiveDaemonGenerations(
  runtimeDir: string,
  /** Checked before each directory read and each generation: a cancelled caller starts no further one. */
  signal?: AbortSignal
): Promise<LiveDaemonGeneration[] | null> {
  const protocols = await discoverDaemonProtocols(runtimeDir, [], signal)
  if (!protocols) {
    return null
  }
  const live: LiveDaemonGeneration[] = []
  for (const protocolVersion of protocols) {
    signal?.throwIfAborted()
    const endpoint = await probeDaemonEndpoint(
      getDaemonSocketPath(runtimeDir, protocolVersion),
      signal
    )
    signal?.throwIfAborted()
    const { status, record } = await inspectDaemonGeneration(runtimeDir, protocolVersion, signal)
    if (status === 'live' && record) {
      live.push({ protocolVersion, entryPath: record.entryPath })
      continue
    }
    signal?.throwIfAborted()
    // Under another spelling of this dir a live daemon fails the path-exact check; re-read it by
    // generation file names only, since a stepped clock must not make a live daemon look exited.
    const files = `daemon-v${protocolVersion}.`
    const aliased =
      record &&
      (await inspectDaemonProcessIdentity(record.pid, files, files, {
        ...record,
        startedAtMs: null
      })) !== 'mismatch'
    if (status !== 'exited' || !endpointIsProvenDead(endpoint) || aliased) {
      // An answering endpoint without a matching record is a daemon running from an unknown bundle.
      return null
    }
  }
  return live
}

/** Every daemon generation alive in this runtime dir, sorted; null when any one cannot be ruled in or out. */
export async function listLiveDaemonProtocols(
  runtimeDir: string,
  knownProtocols: readonly number[],
  signal?: AbortSignal
): Promise<number[] | null> {
  const protocols = await discoverDaemonProtocols(runtimeDir, knownProtocols, signal)
  if (!protocols) {
    return null
  }
  const live: number[] = []
  for (const protocol of protocols) {
    signal?.throwIfAborted()
    // Legacy discovery attaches any answering endpoint, whatever its pid record says.
    const endpoint = await probeDaemonEndpoint(getDaemonSocketPath(runtimeDir, protocol), signal)
    if (endpoint === 'connected') {
      live.push(protocol)
    } else if (
      !endpointIsProvenDead(endpoint) ||
      (await inspectDaemonGeneration(runtimeDir, protocol, signal)).status !== 'exited'
    ) {
      return null
    }
  }
  return live
}
