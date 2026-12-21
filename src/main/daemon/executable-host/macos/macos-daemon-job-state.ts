import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import { macDaemonJobLabel } from './macos-daemon-job-label'

const JOB_REMOVAL_TIMEOUT_MS = 3_000
const JOB_REMOVAL_POLL_MS = 50
const JOB_RETIREMENT_POLL_MS = 250

export type MacDaemonJobState = 'running' | 'stopped' | 'missing' | 'unverifiable'
export type MacDaemonStartupJobState = MacDaemonJobState | 'starting'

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
  treatNeverStartedAsStarting: boolean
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
export function readMacDaemonStartupJobState(service: string): Promise<MacDaemonStartupJobState> {
  return queryMacDaemonJobState(service, true)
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

/** Release only missing or confirmed-stopped jobs so no process can still start under this label. */
export async function releaseMacDaemonJob(
  service: string,
  waitUntilMs = Date.now(),
  isCanceled?: () => boolean
): Promise<boolean> {
  let state = await readMacDaemonStartupJobState(service)
  // Endpoint retirement can precede process exit; never boot out a running or unreadable job.
  while ((state === 'running' || state === 'starting') && Date.now() < waitUntilMs) {
    await delay(Math.max(1, Math.min(JOB_RETIREMENT_POLL_MS, waitUntilMs - Date.now())))
    state = await readMacDaemonStartupJobState(service)
  }
  if (isCanceled?.() || state !== 'stopped') {
    return state === 'missing'
  }
  return stopMacDaemonJob(service).then(
    () => true,
    () => false
  )
}

/** Alternate between primary and `-ho` launchd slots; returns null if neither slot is free. */
export async function pickStagedMacDaemonLabelSuffix(
  userDataPath: string,
  protocolVersion: number,
  primarySuffix?: string
): Promise<{ suffix: string | undefined } | null> {
  const standbySuffix = `${primarySuffix ?? 'primary'}-ho`
  if (process.platform !== 'darwin' || typeof process.getuid !== 'function') {
    return { suffix: standbySuffix }
  }
  const domain = `gui/${process.getuid()}`
  const primaryService = `${domain}/${macDaemonJobLabel(userDataPath, protocolVersion, primarySuffix)}`
  const standbyService = `${domain}/${macDaemonJobLabel(userDataPath, protocolVersion, standbySuffix)}`
  const [primaryState, standbyState] = await Promise.all([
    readMacDaemonStartupJobState(primaryService),
    readMacDaemonStartupJobState(standbyService)
  ])
  if (primaryState === 'missing' || primaryState === 'stopped') {
    return { suffix: primarySuffix }
  }
  if (standbyState === 'missing' || standbyState === 'stopped') {
    return { suffix: standbySuffix }
  }
  return null
}
