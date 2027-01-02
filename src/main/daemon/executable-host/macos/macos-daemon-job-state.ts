import { constants } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import { ORCA_INTERNAL_CHILD_FLAG } from '#shared/runtime/orcad-internal-child'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  isMacPrimaryStandbySlot,
  MAC_PRIMARY_SLOTS,
  macDaemonJobLabel,
  macDaemonSlots,
  type MacPrimaryStandbySlot
} from './macos-daemon-job-label'

const JOB_REMOVAL_TIMEOUT_MS = 3_000
const JOB_REMOVAL_POLL_MS = 50
const JOB_RETIREMENT_POLL_MS = 250
const NEVER_RUN_RELEASE_WAIT_MS = 2_000
const JOB_KICKSTART_TIMEOUT_MS = 5_000

export type MacDaemonJobState = 'running' | 'stopped' | 'missing' | 'unverifiable'
export type MacDaemonStartupJobState = MacDaemonJobState | 'starting'

/** What launchd last said about a job before its label was released. */
export type ReleasedMacDaemonJob = {
  state: 'stopped' | 'missing'
  launchNonce?: string
  isBun?: boolean
  code?: number
  signal?: string
}

export function parseMacDaemonJobArguments(stdout: string): string[] {
  const block = /^\targuments = \{\n((?:\t\t[^\n]*\n)+)\t\}$/m.exec(stdout)?.[1]
  return (
    block
      ?.split('\n')
      .filter(Boolean)
      .map((line) => line.slice(2)) ?? []
  )
}

function parseStoppedMacDaemonJob(stdout: string): ReleasedMacDaemonJob {
  const args = parseMacDaemonJobArguments(stdout)
  const nonceAt = args.indexOf('--launch-nonce')
  const code = /^\tlast exit code = (\d+)/m.exec(stdout)?.[1]
  const signal = /^\tlast terminating signal = .*: (\d+)$/m.exec(stdout)?.[1]
  return {
    state: 'stopped',
    isBun: args.includes(ORCA_INTERNAL_CHILD_FLAG),
    ...(nonceAt !== -1 ? { launchNonce: args[nonceAt + 1] } : {}),
    ...(code ? { code: Number(code) } : {}),
    ...(signal
      ? {
          signal:
            Object.entries(constants.signals).find(([, value]) => value === Number(signal))?.[0] ??
            'other'
        }
      : {})
  }
}

export function parseMacDaemonJobState(
  stdout: string,
  options?: { treatNeverStartedAsStarting?: boolean }
): MacDaemonStartupJobState {
  // Nested resource-pressure states do not describe the job’s process.
  const state = /^\tstate = (.+)$/m.exec(stdout)?.[1]
  if (state === 'running') {
    return 'running'
  }
  if (state === 'not running') {
    if (
      options?.treatNeverStartedAsStarting &&
      /^\truns = 0$/m.test(stdout) &&
      /^\tlast exit code = \(never exited\)$/m.test(stdout)
    ) {
      return 'starting'
    }
    return 'stopped'
  }
  return 'unverifiable'
}

async function queryMacDaemonJobState(
  service: string,
  treatNeverStartedAsStarting: boolean,
  onOutput?: (stdout: string) => void
): Promise<MacDaemonStartupJobState> {
  try {
    const result = await runProcess({
      program: '/bin/launchctl',
      args: ['print', service],
      timeoutMs: 3_000,
      maxOutputBytes: 128 * 1024
    })
    if (result.timedOut || result.outputTruncated) {
      return 'unverifiable'
    }
    if (
      result.code === 113 &&
      result.stderr.includes('Could not find service') &&
      !/Operation not permitted|Permission denied/i.test(result.stderr)
    ) {
      return 'missing'
    }
    if (result.code !== 0) {
      return 'unverifiable'
    }
    onOutput?.(result.stdout)
    return parseMacDaemonJobState(result.stdout, { treatNeverStartedAsStarting })
  } catch {
    return 'unverifiable'
  }
}

export async function readMacDaemonJobState(service: string): Promise<MacDaemonJobState> {
  const state = await queryMacDaemonJobState(service, false)
  return state === 'starting' ? 'stopped' : state
}

/** During initial startup wait, treat a never-run RunAtLoad job as starting rather than exited early. */
export function readMacDaemonStartupJobState(
  service: string,
  onOutput?: (stdout: string) => void
): Promise<MacDaemonStartupJobState> {
  return queryMacDaemonJobState(service, true, onOutput)
}

export async function stopMacDaemonJob(service: string): Promise<void> {
  await runProcess({
    program: '/bin/launchctl',
    args: ['bootout', service],
    timeoutMs: 10_000,
    maxOutputBytes: 8192
  })
  // bootout can return before launchd releases the label for bootstrap.
  const goneByMs = Date.now() + JOB_REMOVAL_TIMEOUT_MS
  while ((await readMacDaemonJobState(service)) !== 'missing') {
    if (Date.now() >= goneByMs) {
      throw new Error('Could not stop the macOS terminal service')
    }
    await delay(JOB_REMOVAL_POLL_MS)
  }
}

/** Start a registered job that launchd never ran; without -k this cannot restart a running one. */
export async function kickstartMacDaemonJob(service: string, deadlineMs: number): Promise<void> {
  try {
    const { code, timedOut, stderr } = await runProcess({
      program: '/bin/launchctl',
      args: ['kickstart', service],
      timeoutMs: Math.max(1, Math.min(JOB_KICKSTART_TIMEOUT_MS, deadlineMs - Date.now())),
      maxOutputBytes: 8192
    })
    if (code !== 0 || timedOut) {
      throw new Error(`launchctl kickstart code=${code} timedOut=${timedOut}: ${stderr.trim()}`)
    }
  } catch (error) {
    console.warn('[daemon] Could not kickstart the macOS terminal service', error)
  }
}

/** Release only missing, stopped or persistently never-run jobs so no process can still start under this label. */
export async function releaseMacDaemonJob(
  service: string,
  waitUntilMs = Date.now(),
  isCanceled?: () => boolean,
  neverRunWaitMs = NEVER_RUN_RELEASE_WAIT_MS,
  onReleased?: (job: ReleasedMacDaemonJob) => void
): Promise<boolean> {
  // Another launch may have just bootstrapped a never-run job, so give it time to spawn.
  const neverRunUntilMs = Math.max(waitUntilMs, Date.now() + neverRunWaitMs)
  const waitEndMs = (state: MacDaemonStartupJobState): number =>
    state === 'starting' ? neverRunUntilMs : state === 'running' ? waitUntilMs : 0
  let output = ''
  const readState = () =>
    readMacDaemonStartupJobState(service, (stdout) => {
      output = stdout
    })
  let state = await readState()
  // Endpoint retirement can precede process exit; never boot out a running or unreadable job.
  while (Date.now() < waitEndMs(state)) {
    await delay(Math.max(1, Math.min(JOB_RETIREMENT_POLL_MS, waitEndMs(state) - Date.now())))
    state = await readState()
  }
  if (state === 'missing') {
    onReleased?.({ state })
  } else if (state === 'stopped') {
    onReleased?.(parseStoppedMacDaemonJob(output))
  }
  // Keep this read and the bootout adjacent: a never-run job can still spawn at any time.
  if (isCanceled?.() || (state !== 'stopped' && state !== 'starting')) {
    return state === 'missing'
  }
  return stopMacDaemonJob(service).then(
    () => true,
    () => false
  )
}

const slotService = (userDataPath: string, suffix?: string): string =>
  `gui/${process.getuid?.()}/${macDaemonJobLabel(userDataPath, PROTOCOL_VERSION, suffix)}`

/** Free slots in order, then those whose job never ran (a launch releases one only if it stays so). */
async function listUsableMacDaemonSlots<T extends string | undefined>(
  userDataPath: string,
  slots: readonly T[]
): Promise<T[]> {
  const states = await Promise.all(
    slots.map((slot) => readMacDaemonStartupJobState(slotService(userDataPath, slot)))
  )
  return [
    ...slots.filter((_, index) => states[index] === 'missing' || states[index] === 'stopped'),
    ...slots.filter((_, index) => states[index] === 'starting')
  ]
}

/** Returns null if no slot of this role is free. */
export async function pickStagedMacDaemonLabelSuffix(
  userDataPath: string,
  primarySuffix?: string
): Promise<{ suffix: string | undefined } | null> {
  const slots = macDaemonSlots(primarySuffix)
  if (process.platform !== 'darwin' || typeof process.getuid !== 'function') {
    return { suffix: slots[1] }
  }
  const usable = await listUsableMacDaemonSlots(userDataPath, slots)
  return usable.length > 0 ? { suffix: usable[0] } : null
}

/**
 * Takes a slot beside an occupied plain label, waiting until `waitUntilMs` for one to be released.
 * A slot launchd won't release is skipped while `launchByMs` leaves time to try another.
 */
export async function releaseMacStandbySlot(
  userDataPath: string,
  waitUntilMs: number,
  launchByMs: number,
  isCanceled: () => boolean
): Promise<MacPrimaryStandbySlot | null> {
  const standbys = MAC_PRIMARY_SLOTS.filter(isMacPrimaryStandbySlot)
  for (;;) {
    const usable = await listUsableMacDaemonSlots(userDataPath, standbys)
    for (const [index, slot] of usable.entries()) {
      if (isCanceled() || (index > 0 && Date.now() >= launchByMs)) {
        return null
      }
      if (await releaseMacDaemonJob(slotService(userDataPath, slot), Date.now(), isCanceled)) {
        return slot
      }
    }
    if (isCanceled() || Date.now() >= waitUntilMs) {
      return null
    }
    await delay(JOB_RETIREMENT_POLL_MS)
  }
}

export async function hasFreeMacDaemonSlot(
  userDataPath: string,
  primarySuffix?: string
): Promise<boolean> {
  return (await pickStagedMacDaemonLabelSuffix(userDataPath, primarySuffix)) !== null
}
