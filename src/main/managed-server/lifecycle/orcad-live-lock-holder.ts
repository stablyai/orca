// Recover live orcad ownership and bound endpoint from data-root records when slot markers are missing or stale (#59592).
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import {
  parseOrcadInstanceLockRecord,
  type OrcadLockRecord
} from '../../orcad/instance-lock/orcad-instance-lock-record'
import { MAX_ORCAD_LOCK_BYTES } from '../../orcad/instance-lock/orcad-instance-lock-reclaim'
import { compareOrcadProcessIdentity } from '../../orcad/instance-lock/orcad-process-start-time'
import { START_TIME_TOLERANCE_MS } from '../../daemon/endpoint/identity/daemon-process-start-time'
import { readBoundedOrcadRemoteRecord } from '../install/orcad-remote-record-file'
import {
  execOrcadRemote,
  type OrcadRemoteExecTarget
} from '../install/orcad-remote-runtime-control'
import { orcadWindowsHomeOpCommand } from '../install/orcad-remote-windows-node'
import { parseInitialOrcadActivationAdmission } from '../activation/orcad-initial-activation-admission'
import {
  parsePosixPidAndHostIdentityProbe,
  parseRuntimeMetadataEndpoint,
  posixPidAndHostIdentityProbeCommand,
  type OrcadPidLiveness,
  type OrcadPidProbe,
  type ParsedRuntimeMetadataEndpoint
} from './orcad-live-lock-holder-posix-probe'

export {
  parsePosixPidAndHostIdentityProbe,
  parseRuntimeMetadataEndpoint,
  posixPidAndHostIdentityProbeCommand,
  type OrcadPidLiveness,
  type OrcadPidProbe,
  type ParsedRuntimeMetadataEndpoint
}

const MAX_RUNTIME_METADATA_BYTES = 64 * 1024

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

function compareRemoteLockHolderIdentity(
  lock: OrcadLockRecord,
  probe: OrcadPidProbe,
  hostBootId: string | null
): ReturnType<typeof compareOrcadProcessIdentity> {
  const bootId = probe.bootId ?? hostBootId
  return compareOrcadProcessIdentity(lock.pid, lock, {
    startedAtMs: () => probe.startedAtMs ?? null,
    incarnation: () =>
      probe.linuxStartTicks && bootId ? { linuxStartTicks: probe.linuxStartTicks, bootId } : null,
    ownerUid: () => probe.ownerUid ?? null,
    platform: probe.platform
  })
}

function checkRuntimeMetadataOnly(
  runtimeRecord: OrcadRemoteRecordSnapshot,
  stalePid: number | null,
  pidProbe: (pid: number) => OrcadPidProbe
): OrcadLiveLockHolder {
  if (runtimeRecord.state === 'absent') {
    return { state: 'absent' }
  }
  const runtime = parseRuntimeMetadataEndpoint(runtimeRecord.raw)
  if (!runtime) {
    return { state: 'unverifiable', reason: 'orca-runtime.json is malformed' }
  }
  if (stalePid !== null && runtime.pid === stalePid) {
    return { state: 'absent' }
  }
  const probe = pidProbe(runtime.pid)
  if (probe.liveness === 'DEAD') {
    return { state: 'absent' }
  }
  if (probe.liveness !== 'LIVE') {
    return { state: 'unverifiable', reason: 'orca-runtime.json holder liveness is unverifiable' }
  }
  if (runtime.startedAt === null || probe.startedAtMs == null) {
    return {
      state: 'unverifiable',
      reason: 'orca-runtime.json holder process incarnation could not be verified'
    }
  }
  // Wall-clock steps shift btime/lstart without PID reuse; without tick/boot identity, fail closed.
  if (probe.startedAtMs > runtime.startedAt + START_TIME_TOLERANCE_MS) {
    return {
      state: 'unverifiable',
      reason: 'orca-runtime.json holder process start time disagrees with recorded timestamp'
    }
  }
  return {
    state: 'live',
    pid: runtime.pid,
    boundEndpoint: runtime.boundEndpoint,
    boundPort: runtime.boundPort,
    source: 'orca-runtime.json',
    role: 'orcad'
  }
}

/** Pure evaluator for `orcad.lock` + `orca-runtime.json` liveness and bound endpoint recovery. */
export function evaluateLiveOrcadLockHolder(input: {
  lockRecord: OrcadRemoteRecordSnapshot
  runtimeRecord: OrcadRemoteRecordSnapshot
  hostMachineId: string | null
  hostBootId: string | null
  pidProbe: (pid: number) => OrcadPidProbe
}): OrcadLiveLockHolder {
  const { lockRecord, runtimeRecord, hostMachineId, hostBootId, pidProbe } = input
  if (lockRecord.state === 'absent') {
    return checkRuntimeMetadataOnly(runtimeRecord, null, pidProbe)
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
      return checkRuntimeMetadataOnly(runtimeRecord, lock.pid, pidProbe)
    }
  }
  const probe = pidProbe(lock.pid)
  if (probe.liveness === 'UNKNOWN') {
    return { state: 'unverifiable', reason: 'orcad.lock holder liveness is unverifiable' }
  }
  if (probe.liveness === 'DEAD') {
    return checkRuntimeMetadataOnly(runtimeRecord, lock.pid, pidProbe)
  }
  const identityVerdict = compareRemoteLockHolderIdentity(lock, probe, hostBootId)
  if (identityVerdict === 'differs') {
    return checkRuntimeMetadataOnly(runtimeRecord, lock.pid, pidProbe)
  }
  if (identityVerdict !== 'matches') {
    return {
      state: 'unverifiable',
      reason: 'orcad.lock holder process incarnation could not be verified'
    }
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
  const parsedLock =
    lockRecord.state === 'present' ? parseOrcadInstanceLockRecord(lockRecord.raw) : null
  const parsedRuntime =
    runtimeRecord.state === 'present' ? parseRuntimeMetadataEndpoint(runtimeRecord.raw) : null
  const evaluated = evaluateLiveOrcadLockHolder({
    lockRecord,
    runtimeRecord,
    hostMachineId: null,
    hostBootId: null,
    pidProbe: (pid) => {
      // Never mark unreported snapshot PIDs DEAD when admission reports a different live owner.
      if (pid !== livePid) {
        return { liveness: 'UNKNOWN' }
      }
      const startedAtMs =
        parsedLock?.pid === livePid
          ? parsedLock.startedAtMs
          : parsedRuntime?.pid === livePid
            ? parsedRuntime.startedAt
            : null
      return { liveness: 'LIVE', startedAtMs, platform: 'win32' }
    }
  })
  return evaluated.state === 'absent'
    ? { state: 'unverifiable', reason: admission.reason }
    : evaluated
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
  const probeByPid = new Map<number, OrcadPidProbe>()
  for (const pid of candidatePids) {
    const probed = parsePosixPidAndHostIdentityProbe(
      await execOrcadRemote(target, posixPidAndHostIdentityProbeCommand(pid))
    )
    hostMachineId ??= probed.hostMachineId
    hostBootId ??= probed.hostBootId
    probeByPid.set(pid, probed)
    const previousBootLock = Boolean(
      parsedLock?.machineIdentity &&
      hostMachineId &&
      parsedLock.machineIdentity === hostMachineId &&
      parsedLock.bootId &&
      hostBootId &&
      parsedLock.bootId !== hostBootId
    )
    // Short-circuit once a current-boot lock holder is live or unverifiable (not dead or reused).
    if (parsedLock && pid === parsedLock.pid && !previousBootLock && probed.liveness !== 'DEAD') {
      const verdict =
        probed.liveness === 'LIVE'
          ? compareRemoteLockHolderIdentity(parsedLock, probed, hostBootId)
          : null
      if (verdict !== 'differs') {
        break
      }
    }
  }
  return evaluateLiveOrcadLockHolder({
    lockRecord,
    runtimeRecord,
    hostMachineId,
    hostBootId,
    pidProbe: (pid) => probeByPid.get(pid) ?? { liveness: 'UNKNOWN' }
  })
}
