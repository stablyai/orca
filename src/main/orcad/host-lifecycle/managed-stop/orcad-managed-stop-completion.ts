// Request shutdown without signaling; only kernel identity, owner change or PID absence proves exit.
import { setTimeout as delay } from 'node:timers/promises'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import {
  OrcadManagedStopRequestSchema,
  orcadManagedStopRequestKey,
  type OrcadManagedStopInstance,
  type OrcadManagedStopRequest,
  type OrcadManagedStopVerdict
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import {
  compareOrcadProcessIdentity,
  recordedOrcadProcessIncarnation,
  type OrcadProcessIdentityReaders,
  type OrcadRecordedIdentity
} from '../../instance-lock/orcad-process-start-time'
import { getPsProcessIdentityAsync } from '../../../daemon/endpoint/identity/daemon-process-identity-query'
import { inspectProcessSignal } from '../../../daemon/endpoint/identity/daemon-process-inspection'
import {
  persistOrcadCompletedStopReceipt,
  pollOrcadStopDecision
} from './orcad-completed-stop-receipt'
import { readOrcadManagedStopDecision } from './orcad-managed-stop-decision'
import { withdrawOrcadManagedStopRequest } from './orcad-managed-stop-cancellation'
import {
  orcadInstanceLockNames,
  orcadManagedStopRequestPath,
  readOrcadInstanceLockNaming,
  readOrcadManagedStopRequest
} from './orcad-managed-stop-request'
import {
  ORCAD_STOP_COMPLETION_POLL_ATTEMPTS,
  ORCAD_STOP_COMPLETION_POLL_MS
} from './orcad-stop-deadlines'
import { isFileMissing } from '../../../../shared/errors/errno-code'

type OrcadProcessProbe = (pid: number) => 'alive' | 'missing' | 'unverifiable'

export type OrcadManagedStopCompletionOptions = OrcadProcessIdentityReaders & {
  probeProcess?: OrcadProcessProbe
  sleep?: () => Promise<void>
  attempts?: number
  now?: () => Date
}

function defaultProbe(pid: number): ReturnType<OrcadProcessProbe> {
  const signal = inspectProcessSignal(pid)
  // EPERM proves some process holds the PID; it cannot prove ours exited.
  return signal === 'occupied' ? 'alive' : signal === 'missing' ? 'missing' : 'unverifiable'
}

async function observeInstance(
  instance: OrcadManagedStopInstance,
  recorded: OrcadRecordedIdentity,
  options: OrcadManagedStopCompletionOptions
): Promise<OrcadManagedStopVerdict> {
  const probe = (options.probeProcess ?? defaultProbe)(instance.pid)
  if (probe !== 'alive') {
    return probe === 'missing' ? 'exited' : 'unverifiable'
  }
  // macOS reads start time by forking setuid ps: run it async so polls never block this loop.
  // Linux procfs, Windows kernel reads and recorded incarnations stay with the sync readers.
  const startedAtMs =
    process.platform !== 'darwin' ||
    options.startedAtMs ||
    recordedOrcadProcessIncarnation(recorded)
      ? undefined
      : ((await getPsProcessIdentityAsync(instance.pid))?.startedAtMs ?? null)
  // Wall-clock drift alone cannot prove PID reuse.
  const identity = compareOrcadProcessIdentity(
    instance.pid,
    recorded,
    startedAtMs === undefined ? options : { ...options, startedAtMs: () => startedAtMs }
  )
  return identity === 'differs' ? 'exited' : identity === 'unproven' ? 'unverifiable' : 'live'
}

/** Recover incarnation data from the lock for older clients that omit it. */
function recordedIdentity(instance: OrcadManagedStopInstance): OrcadRecordedIdentity {
  if (recordedOrcadProcessIncarnation(instance)) {
    return instance
  }
  let record: OrcadRecordedIdentity | null = null
  try {
    record = readOrcadInstanceLockNaming(instance)
  } catch {
    return instance
  }
  if (!record) {
    return instance
  }
  return { ...instance, ...recordedOrcadProcessIncarnation(record), identity: record.identity }
}

export async function completeOrcadManagedStop(
  input: OrcadManagedStopRequest,
  options: OrcadManagedStopCompletionOptions = {}
): Promise<OrcadManagedStopVerdict> {
  const request = OrcadManagedStopRequestSchema.parse(input)
  const attempts = options.attempts ?? ORCAD_STOP_COMPLETION_POLL_ATTEMPTS
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 240) {
    throw new Error('orcad_managed_stop_invalid_attempts')
  }
  const completed = (): 'exited' => {
    persistOrcadCompletedStopReceipt(request, (options.now ?? (() => new Date()))())
    return 'exited'
  }
  const recorded = recordedIdentity(request.instance)
  let verdict = await observeInstance(request.instance, recorded, options)
  if (verdict !== 'live') {
    return verdict === 'exited' ? completed() : verdict
  }
  if (!lockStillNamesInstance(request.instance)) {
    // A live process that relinquished its lock is no longer ours to address.
    return 'unverifiable'
  }
  if (readOrcadManagedStopDecision(request) === 'canceled') {
    return 'live'
  }
  const requestPath = orcadManagedStopRequestPath(request.instance)
  if (!existingRequestMatches(requestPath, request)) {
    return 'unverifiable'
  }
  if (!writeDurableSecureJsonFile(requestPath, request)) {
    throw new Error('orcad_managed_stop_request_permissions_unconfirmed')
  }
  // A cancel between the first check and write had no request file to remove.
  let decision = readOrcadManagedStopDecision(request)
  if (decision === 'canceled') {
    withdrawOrcadManagedStopRequest(request)
    return 'live'
  }
  for (let attempt = 0; attempt < attempts; attempt++) {
    await (options.sleep ?? (() => delay(ORCAD_STOP_COMPLETION_POLL_MS)))()
    verdict = await observeInstance(request.instance, recorded, options)
    if (verdict !== 'live') {
      return verdict === 'exited' ? completed() : verdict
    }
    // A refused stop leaves the server alive. Let the desktop reopen sends immediately.
    decision ??= await pollOrcadStopDecision(request)
    if (decision === 'canceled') {
      return 'live'
    }
  }
  return 'live'
}

function lockStillNamesInstance(instance: OrcadManagedStopInstance): boolean {
  try {
    return orcadInstanceLockNames(instance)
  } catch {
    return false
  }
}

function existingRequestMatches(path: string, request: OrcadManagedStopRequest): boolean {
  try {
    return (
      orcadManagedStopRequestKey(readOrcadManagedStopRequest(path)) ===
      orcadManagedStopRequestKey(request)
    )
  } catch (error) {
    return isFileMissing(error)
  }
}
