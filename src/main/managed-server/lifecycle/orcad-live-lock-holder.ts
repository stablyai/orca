// Recover live orcad ownership and bound endpoint from data-root records when slot markers are missing or stale (#59592).
import {
  findTransport,
  PRIMARY_RUNTIME_METADATA_FILE,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { parseOrcadInstanceLockRecord } from '../../orcad/instance-lock/orcad-instance-lock-record'
import { MAX_ORCAD_LOCK_BYTES } from '../../orcad/instance-lock/orcad-instance-lock-reclaim'
import { posixProcessAliveShellFunction } from '../install/orcad-remote-host-support'
import { readBoundedOrcadRemoteRecord } from '../install/orcad-remote-record-file'
import {
  execOrcadRemote,
  type OrcadRemoteExecTarget
} from '../install/orcad-remote-runtime-control'
import { orcadWindowsHomeOpCommand } from '../install/orcad-remote-windows-node'
import { parseInitialOrcadActivationAdmission } from '../activation/orcad-initial-activation-admission'

const MAX_RUNTIME_METADATA_BYTES = 64 * 1024
const LINUX_MACHINE_ID_PATTERN = /^[a-f0-9]{32}$/u

export type OrcadPidLiveness = 'LIVE' | 'DEAD' | 'UNKNOWN'

export type OrcadRemoteRecordSnapshot = { state: 'absent' } | { state: 'present'; raw: string }

export type OrcadLiveLockHolder =
  | {
      state: 'live'
      pid: number
      boundEndpoint: string | null
      boundPort: number | null
      source: 'orcad.lock' | 'orca-runtime.json'
      role: 'orcad' | 'desktop'
    }
  | { state: 'absent' }
  | { state: 'unverifiable'; reason: string }

export type OrcadLiveLockHolderTarget = OrcadRemoteExecTarget & {
  userDataDir: string
}

export type ParsedRuntimeMetadataEndpoint = {
  pid: number
  boundEndpoint: string | null
  boundPort: number | null
}

function parseWebSocketPort(endpoint: string): number | null {
  try {
    const parsed = new URL(endpoint)
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return null
    }
    const port = Number(parsed.port)
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
  } catch {
    return null
  }
}

export function parseRuntimeMetadataEndpoint(raw: string): ParsedRuntimeMetadataEndpoint | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const metadata = parsed as RuntimeMetadata
  const pid = metadata.pid
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return null
  }
  const ws = findTransport(metadata, 'websocket')
  const endpoint = ws && typeof ws.endpoint === 'string' ? ws.endpoint : null
  const boundPort = endpoint ? parseWebSocketPort(endpoint) : null
  return {
    pid,
    boundEndpoint: boundPort !== null ? endpoint : null,
    boundPort
  }
}

function checkRuntimeMetadataOnly(
  runtimeRecord: OrcadRemoteRecordSnapshot,
  deadLockPid: number | null,
  pidLiveness: (pid: number) => OrcadPidLiveness
): OrcadLiveLockHolder {
  if (runtimeRecord.state === 'absent') {
    return { state: 'absent' }
  }
  const runtime = parseRuntimeMetadataEndpoint(runtimeRecord.raw)
  if (!runtime) {
    return { state: 'unverifiable', reason: 'orca-runtime.json is malformed' }
  }
  if (deadLockPid !== null && runtime.pid === deadLockPid) {
    return { state: 'absent' }
  }
  const liveness = pidLiveness(runtime.pid)
  if (liveness === 'LIVE') {
    return {
      state: 'live',
      pid: runtime.pid,
      boundEndpoint: runtime.boundEndpoint,
      boundPort: runtime.boundPort,
      source: 'orca-runtime.json',
      role: 'orcad'
    }
  }
  if (liveness === 'DEAD') {
    return { state: 'absent' }
  }
  return { state: 'unverifiable', reason: 'orca-runtime.json holder liveness is unverifiable' }
}

/** Pure evaluator for `orcad.lock` + `orca-runtime.json` liveness and bound endpoint recovery. */
export function evaluateLiveOrcadLockHolder(input: {
  lockRecord: OrcadRemoteRecordSnapshot
  runtimeRecord: OrcadRemoteRecordSnapshot
  hostMachineId: string | null
  hostBootId: string | null
  pidLiveness: (pid: number) => OrcadPidLiveness
}): OrcadLiveLockHolder {
  const { lockRecord, runtimeRecord, hostMachineId, hostBootId, pidLiveness } = input
  if (lockRecord.state === 'absent') {
    return checkRuntimeMetadataOnly(runtimeRecord, null, pidLiveness)
  }
  const lock = parseOrcadInstanceLockRecord(lockRecord.raw)
  if (!lock) {
    return { state: 'unverifiable', reason: 'orcad.lock is malformed or being written' }
  }
  if (lock.machineIdentity && hostMachineId) {
    if (lock.machineIdentity !== hostMachineId) {
      return { state: 'unverifiable', reason: 'orcad.lock belongs to another machine' }
    }
    if (lock.bootId && hostBootId && lock.bootId !== hostBootId) {
      return checkRuntimeMetadataOnly(runtimeRecord, lock.pid, pidLiveness)
    }
  }
  const liveness = pidLiveness(lock.pid)
  if (liveness === 'UNKNOWN') {
    return { state: 'unverifiable', reason: 'orcad.lock holder liveness is unverifiable' }
  }
  if (liveness === 'DEAD') {
    return checkRuntimeMetadataOnly(runtimeRecord, lock.pid, pidLiveness)
  }
  const runtime =
    runtimeRecord.state === 'present' ? parseRuntimeMetadataEndpoint(runtimeRecord.raw) : null
  const matching = runtime && runtime.pid === lock.pid ? runtime : null
  return {
    state: 'live',
    pid: lock.pid,
    boundEndpoint: matching?.boundEndpoint ?? null,
    boundPort: matching?.boundPort ?? null,
    source: 'orcad.lock',
    role: lock.role ?? 'orcad'
  }
}

export function posixPidAndHostIdentityProbeCommand(pid: number): string {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error(`orcad_probe_pid_invalid:${String(pid)}`)
  }
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    `printf 'MACHINE=%s\\n' "$(cat /etc/machine-id 2>/dev/null | tr -d ' \\t\\r\\n')";`,
    `printf 'BOOT=%s\\n' "$(cat /proc/sys/kernel/random/boot_id 2>/dev/null | tr -d ' \\t\\r\\n')";`,
    `printf 'STATE=';`,
    `if orcad_alive ${String(pid)}; then echo LIVE; else echo DEAD; fi`
  ].join(' ')
}

export function parsePosixPidAndHostIdentityProbe(output: string): {
  hostMachineId: string | null
  hostBootId: string | null
  liveness: OrcadPidLiveness
} {
  let hostMachineId: string | null = null
  let hostBootId: string | null = null
  let liveness: OrcadPidLiveness = 'UNKNOWN'
  for (const rawLine of output.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line.startsWith('MACHINE=')) {
      const value = line.slice('MACHINE='.length).trim()
      hostMachineId = LINUX_MACHINE_ID_PATTERN.test(value) && !/^0+$/u.test(value) ? value : null
    } else if (line.startsWith('BOOT=')) {
      const value = line.slice('BOOT='.length).trim()
      hostBootId = value.length > 0 ? value : null
    } else if (line.startsWith('STATE=')) {
      const value = line.slice('STATE='.length).trim()
      liveness = value === 'LIVE' || value === 'DEAD' ? value : 'UNKNOWN'
    }
  }
  return { hostMachineId, hostBootId, liveness }
}

async function probeWindowsLockHolder(
  target: OrcadLiveLockHolderTarget,
  lockRecord: OrcadRemoteRecordSnapshot,
  runtimeRecord: OrcadRemoteRecordSnapshot
): Promise<OrcadLiveLockHolder> {
  if (!target.remoteHome) {
    return { state: 'unverifiable', reason: 'missing remoteHome for Windows owner probe' }
  }
  const output = await execOrcadRemote(
    target,
    orcadWindowsHomeOpCommand(target.host, target.remoteHome, 'owner-admission', [
      target.userDataDir
    ])
  )
  const admission = parseInitialOrcadActivationAdmission(output)
  if (admission.decision === 'proceed') {
    return { state: 'absent' }
  }
  if (!admission.livePid) {
    return { state: 'unverifiable', reason: admission.reason }
  }
  const livePid = Number(admission.livePid)
  return evaluateLiveOrcadLockHolder({
    lockRecord,
    runtimeRecord,
    hostMachineId: null,
    hostBootId: null,
    pidLiveness: (pid) => (pid === livePid ? 'LIVE' : 'DEAD')
  })
}

/** Check `<userDataDir>/orcad.lock` and `<userDataDir>/orca-runtime.json` for a live lock holder and bound endpoint. */
export async function probeLiveOrcadLockHolder(
  target: OrcadLiveLockHolderTarget
): Promise<OrcadLiveLockHolder> {
  const lockPath = joinRemotePath(target.host, target.userDataDir, ORCAD_LOCK_FILE_NAME)
  const runtimePath = joinRemotePath(target.host, target.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  const lockRecord = await readBoundedOrcadRemoteRecord(target, lockPath, MAX_ORCAD_LOCK_BYTES)
  const runtimeRecord = await readBoundedOrcadRemoteRecord(
    target,
    runtimePath,
    MAX_RUNTIME_METADATA_BYTES
  )
  if (lockRecord.state === 'absent' && runtimeRecord.state === 'absent') {
    return { state: 'absent' }
  }
  if (isWindowsRemoteHost(target.host)) {
    return probeWindowsLockHolder(target, lockRecord, runtimeRecord)
  }
  const parsedLock =
    lockRecord.state === 'present' ? parseOrcadInstanceLockRecord(lockRecord.raw) : null
  const candidatePids = new Set<number>()
  if (parsedLock) {
    candidatePids.add(parsedLock.pid)
  }
  if (runtimeRecord.state === 'present') {
    const runtime = parseRuntimeMetadataEndpoint(runtimeRecord.raw)
    if (runtime) {
      candidatePids.add(runtime.pid)
    }
  }
  let hostMachineId: string | null = null
  let hostBootId: string | null = null
  const livenessByPid = new Map<number, OrcadPidLiveness>()
  for (const pid of candidatePids) {
    const probed = parsePosixPidAndHostIdentityProbe(
      await execOrcadRemote(target, posixPidAndHostIdentityProbeCommand(pid))
    )
    hostMachineId ??= probed.hostMachineId
    hostBootId ??= probed.hostBootId
    livenessByPid.set(pid, probed.liveness)
    const previousBootLock = Boolean(
      parsedLock?.machineIdentity &&
      hostMachineId &&
      parsedLock.machineIdentity === hostMachineId &&
      parsedLock.bootId &&
      hostBootId &&
      parsedLock.bootId !== hostBootId
    )
    // Short-circuit once a current-boot lock holder is proven live or unverifiable.
    if (parsedLock && pid === parsedLock.pid && !previousBootLock && probed.liveness !== 'DEAD') {
      break
    }
  }
  return evaluateLiveOrcadLockHolder({
    lockRecord,
    runtimeRecord,
    hostMachineId,
    hostBootId,
    pidLiveness: (pid) => livenessByPid.get(pid) ?? 'UNKNOWN'
  })
}
