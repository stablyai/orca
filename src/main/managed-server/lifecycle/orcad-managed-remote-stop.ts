// Readiness and instance-lock records must agree before the slot's own build requests a stop.
import { randomUUID } from 'node:crypto'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  selectOrcadSlotEntryCommand,
  selectOrcadSlotRuntimeCommand
} from '../install/orcad-remote-runtime'
import { readWindowsOrcadSlotEntry } from '../install/orcad-remote-launch-windows'
import {
  parseOrcadReadinessWaitOutput,
  readOrcadReadinessNowCommand
} from '../install/orcad-remote-readiness-wait'
import { execOrcadRemote } from '../install/orcad-remote-runtime-control'
import { readBoundedOrcadRemoteRecord } from '../install/orcad-remote-record-file'
import { orcadSlotDir, type OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import {
  orcadWindowsNodeCommandLine,
  orcadWindowsSlotOpCommand,
  readOrcadWindowsEncodedAnswer
} from '../install/orcad-remote-windows-node'
import { ORCAD_WINDOWS_RUNTIME_MARKER } from '../host-state/orcad-windows-host-script'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { parseOrcadInstanceLockRecord } from '../../orcad/instance-lock/orcad-instance-lock-record'
import {
  ORCAD_CANCEL_MANAGED_STOP_FLAG,
  ORCAD_COMPLETE_MANAGED_STOP_FLAG,
  ORCAD_MANAGED_STOP_REQUEST_FILE_FLAG,
  ORCAD_STOP_REQUESTS_CAPABILITY,
  OrcadManagedStopCancellationSchema,
  OrcadManagedStopCompletionSchema,
  type OrcadManagedStopCancellation,
  type OrcadManagedStopCompletion,
  type OrcadManagedStopContext,
  type OrcadManagedStopRequest
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'

const LOCK_RECORD_MAX_BYTES = 64 * 1024

export class OrcadManagedStopDispatchExpiredError extends Error {
  constructor() {
    super('The admission fence went stale before the stop could be sent. Orcad keeps serving.')
  }
}

export function createOrcadManagedStopRequest(
  context: OrcadManagedStopContext,
  transactionId: string,
  admissionDeadline?: number,
  retireIdleDaemon = true
): OrcadManagedStopRequest {
  const request = {
    ...context,
    transactionId,
    ...(retireIdleDaemon ? { retireIdleDaemon: true as const } : {})
  }
  return admissionDeadline === undefined
    ? { ...request, schemaVersion: 1 }
    : { ...request, schemaVersion: 2, admissionDeadline }
}

export type OrcadManagedStopTarget =
  | { state: 'ready'; context: OrcadManagedStopContext; fencedManagedStop: boolean }
  | { state: 'refused'; verdict: 'unverifiable'; code: string; reason: string }

function refused(code: string, reason: string): OrcadManagedStopTarget {
  return { state: 'refused', verdict: 'unverifiable', code, reason }
}

export async function readRemoteOrcadManagedStopTarget(
  options: OrcadSlotOptions,
  version: string
): Promise<OrcadManagedStopTarget> {
  const slotDir = orcadSlotDir(options, version)
  const readiness = parseOrcadReadinessWaitOutput(
    options.host,
    await execOrcadRemote(options, readOrcadReadinessNowCommand(options.host, slotDir))
  )
  if (readiness.state !== 'ready' || !readiness.readiness.health) {
    return refused(
      'orcad_managed_stop_readiness_unverifiable',
      `orcad ${version} has no readable readiness record, so the running instance is unknown.`
    )
  }
  const { health, runtimeId } = readiness.readiness
  if (health.stopRequests !== ORCAD_STOP_REQUESTS_CAPABILITY) {
    return refused(
      'orcad_managed_stop_unsupported',
      `orcad ${version} predates managed stop requests; it can only be stopped by signal.`
    )
  }
  const lockPath = joinRemotePath(options.host, options.userDataDir, ORCAD_LOCK_FILE_NAME)
  const lockRead = await readBoundedOrcadRemoteRecord(options, lockPath, LOCK_RECORD_MAX_BYTES)
  const lock = lockRead.state === 'present' ? parseOrcadInstanceLockRecord(lockRead.raw) : null
  if (!lock || lock.pid !== health.pid || !runtimeId) {
    return refused(
      'orcad_managed_stop_instance_unverifiable',
      `The instance lock does not name the orcad ${version} that published readiness.`
    )
  }
  return {
    state: 'ready',
    fencedManagedStop: health.fencedManagedStop === true,
    context: {
      version,
      runtimeId,
      instance: {
        pid: lock.pid,
        startedAtMs: lock.startedAtMs,
        // Newer slots use boot/start ticks to avoid wall-clock drift; older readers drop them.
        ...(lock.linuxStartTicks && lock.bootId
          ? { linuxStartTicks: lock.linuxStartTicks, bootId: lock.bootId }
          : {}),
        nonce: lock.nonce,
        lockPath
      }
    }
  }
}

export async function completeRemoteOrcadManagedStop(
  options: OrcadSlotOptions,
  request: OrcadManagedStopRequest,
  stillFenced?: () => boolean
): Promise<OrcadManagedStopCompletion> {
  const beforeDispatch =
    stillFenced &&
    (() => {
      if (!stillFenced()) {
        throw new OrcadManagedStopDispatchExpiredError()
      }
    })
  return OrcadManagedStopCompletionSchema.parse(
    await runSlotCommand(options, request, ORCAD_COMPLETE_MANAGED_STOP_FLAG, beforeDispatch)
  )
}

export async function cancelRemoteOrcadManagedStop(
  options: OrcadSlotOptions,
  request: OrcadManagedStopRequest
): Promise<OrcadManagedStopCancellation> {
  return OrcadManagedStopCancellationSchema.parse(
    await runSlotCommand(options, request, ORCAD_CANCEL_MANAGED_STOP_FLAG)
  )
}

// The slot's own build owns its stop-request format.
async function runSlotCommand(
  options: OrcadSlotOptions,
  request: OrcadManagedStopRequest,
  flag: string,
  beforeDispatch?: () => void
): Promise<unknown> {
  const slotDir = orcadSlotDir(options, request.version)
  const output = isWindowsRemoteHost(options.host)
    ? await runWindowsSlotCommand(options, slotDir, request, flag, beforeDispatch)
    : await execOrcadRemote(
        options,
        `${selectOrcadSlotRuntimeCommand(options.host, slotDir, options.nodePath)} && ` +
          `${selectOrcadSlotEntryCommand(options.host, slotDir)}; ` +
          `unset BUN_BE_BUN BUN_OPTIONS; ` +
          `"$orcad_runtime" \${orcad_entry:+"$orcad_entry"} ${flag} ${quotePosixShell(JSON.stringify(request))}`,
        options.signal,
        beforeDispatch
      )
  const line = output
    .trim()
    .split('\n')
    .findLast((candidate) => candidate.trim().startsWith('{'))
  if (!line) {
    throw new Error('orcad managed stop command returned no verifiable answer')
  }
  const parsed: unknown = JSON.parse(line)
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('orcad managed stop command returned no verifiable answer')
  }
  if (!('transactionId' in parsed) || parsed.transactionId !== request.transactionId) {
    throw new Error('orcad managed stop command answered another transaction')
  }
  if (
    request.schemaVersion === 2 &&
    (!('schemaVersion' in parsed) ||
      parsed.schemaVersion !== 2 ||
      !('admissionDeadline' in parsed) ||
      parsed.admissionDeadline !== request.admissionDeadline)
  ) {
    throw new Error('orcad managed stop command did not confirm the admission deadline')
  }
  if (
    request.schemaVersion === 2 &&
    flag === ORCAD_CANCEL_MANAGED_STOP_FLAG &&
    (!('outcome' in parsed) || (parsed.outcome !== 'canceled' && parsed.outcome !== 'dispatched'))
  ) {
    throw new Error('orcad managed stop command did not confirm the stop decision')
  }
  return parsed
}

// Stage JSON on Windows to avoid two command-line quoting layers.
async function runWindowsSlotCommand(
  options: OrcadSlotOptions,
  slotDir: string,
  request: OrcadManagedStopRequest,
  flag: string,
  beforeDispatch?: () => void
): Promise<string> {
  const slotAnswer = await execOrcadRemote(
    options,
    orcadWindowsSlotOpCommand(options.host, slotDir, 'slot-runtime', [slotDir])
  )
  const runtime = readOrcadWindowsEncodedAnswer(slotAnswer, ORCAD_WINDOWS_RUNTIME_MARKER)
  if (!runtime) {
    throw new Error('The Windows host did not name the runtime this orcad slot needs.')
  }
  const entry = readWindowsOrcadSlotEntry(slotAnswer, options.host, slotDir)
  const staged = joinRemotePath(options.host, slotDir, `.orcad-stop-command-${randomUUID()}.json`)
  let removeStaged = true
  try {
    await options.conn.writeFile(staged, JSON.stringify(request), {
      hostPlatform: options.host,
      signal: options.signal
    })
    return await execOrcadRemote(
      options,
      orcadWindowsNodeCommandLine(runtime, [
        ...(entry ? [entry] : []),
        flag,
        ORCAD_MANAGED_STOP_REQUEST_FILE_FLAG,
        staged
      ]),
      options.signal,
      beforeDispatch
    )
  } catch (error) {
    // Unconfirmed commands may still be reading the staged request.
    removeStaged = !isUnconfirmedSshCommandTermination(error)
    throw error
  } finally {
    if (removeStaged) {
      await execOrcadRemote(
        options,
        orcadWindowsSlotOpCommand(options.host, slotDir, 'remove-file', [staged])
      ).catch(() => {})
    }
  }
}
