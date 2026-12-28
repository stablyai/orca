/** The app that started a server is gone: finish its wait, then stop the server only if it never became ready. */
import { ORCAD_STARTUP_READINESS_TIMEOUT_MS } from '#shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import {
  orcadSlotProcessCommand,
  parseOrcadSlotProcess,
  stopNeverReadyOrcadCommand,
  type OrcadSlotProcess
} from '../install/orcad-never-ready-process'
import {
  parseOrcadStopOutcome,
  type OrcadStopOutcome
} from '../install/orcad-remote-process-control'
import {
  ORCAD_READINESS_WAIT_MAX_SECONDS,
  orcadLaunchExitedDuringWait,
  orcadReadinessWaitCommand,
  parseOrcadReadinessWaitOutput
} from '../install/orcad-remote-readiness-wait'
import { execOrcadRemote } from '../install/orcad-remote-runtime-control'
import type { OrcadSlotOptions } from './orcad-recovery-slot'
import { ORCAD_SLOT_STOP_WAIT_SECONDS } from './orcad-slot-stop'

// A host that just woke counts its sleep as age, so its server still gets this long.
const MIN_OBSERVED_MS = 45_000
// An app starts its own wait a little after the process starts.
const LAUNCH_ALLOWANCE_MS = 15_000
const KILL_WAIT_SECONDS = 5

const slotServer = (options: OrcadSlotOptions, remoteInstallDir: string) => ({
  host: options.host,
  remoteInstallDir,
  nodePath: options.nodePath
})

async function readSlotProcess(
  options: OrcadSlotOptions,
  remoteDir: string
): Promise<ReturnType<typeof parseOrcadSlotProcess>> {
  return parseOrcadSlotProcess(
    await execOrcadRemote(options, orcadSlotProcessCommand(slotServer(options, remoteDir)))
  )
}

export async function readOrcadSlotProcess(
  options: OrcadSlotOptions,
  remoteDir: string
): Promise<OrcadSlotProcess | null> {
  return (await readSlotProcess(options, remoteDir))?.process ?? null
}

/** Waits until the slot's live server is ready, exits, or has had a normal start's time. Returns the process it watched. */
export async function waitOutInterruptedStart(
  options: OrcadSlotOptions,
  remoteDir: string,
  /** When the app recorded that it was about to launch. */
  launchRecordedAt: string
): Promise<OrcadSlotProcess | null> {
  const observed = await readSlotProcess(options, remoteDir)
  const limitMs = options.readinessTimeoutMs ?? ORCAD_STARTUP_READINESS_TIMEOUT_MS
  // The shorter of the host's and the app's count, so one clock set forward cannot cut the wait.
  const age = observed?.ageSeconds
    ? Math.min(observed.ageSeconds, (Date.now() - Date.parse(launchRecordedAt)) / 1000)
    : null
  const waitMs =
    age === null
      ? limitMs
      : Math.min(limitMs, Math.max(MIN_OBSERVED_MS, limitMs + LAUNCH_ALLOWANCE_MS - age * 1000))
  const deadline = Date.now() + waitMs
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  for (let left = waitMs; left > 0; left = deadline - Date.now()) {
    options.signal?.throwIfAborted()
    const output = await execOrcadRemote(
      options,
      orcadReadinessWaitCommand(
        options.host,
        remoteDir,
        Math.min(ORCAD_READINESS_WAIT_MAX_SECONDS, Math.ceil(left / 1000))
      )
    )
    if (
      parseOrcadReadinessWaitOutput(options.host, output).state !== 'pending' ||
      orcadLaunchExitedDuringWait(options.host, output)
    ) {
      break
    }
    await sleep(1_000)
  }
  return observed?.process ?? null
}

/** SIGTERM, then SIGKILL if it stays; every check runs again on the host right before each signal. */
export async function stopNeverReadyOrcadSlot(
  options: OrcadSlotOptions,
  remoteDir: string,
  target: OrcadSlotProcess
): Promise<OrcadStopOutcome> {
  const send = async (signal: 'TERM' | 'KILL', waitSeconds: number): Promise<OrcadStopOutcome> =>
    parseOrcadStopOutcome(
      await execOrcadRemote(
        options,
        stopNeverReadyOrcadCommand(slotServer(options, remoteDir), target, signal, waitSeconds)
      )
    )
  const stopped = await send('TERM', ORCAD_SLOT_STOP_WAIT_SECONDS)
  return stopped === 'still-running' ? send('KILL', KILL_WAIT_SECONDS) : stopped
}
