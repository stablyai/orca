// Adapted from David Bebawy's PR #21826: `codesign --display +<pid>` is the probe that answers
// where a running pid's executable lives now. An unresolved image alone does not prove denial.

import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import type { DaemonCodeIdentity } from '#shared/telemetry/daemon-adoption-telemetry'

const CODESIGN_TIMEOUT_MS = 3_000

// An unlinked image lacks Executable= and exits 1 (Darwin 25.5); an exiting PID's "host has no guest" differs.
const UNLINKED_EXECUTABLE_PATTERN = /No such file or directory/
// Squirrel parks the outgoing bundle under a `…ShipIt…` directory in $TMPDIR or ~/Library/Caches.
const PARKED_BUNDLE_PATTERN = /\/[^/]*ShipIt[^/]*\//

export type MacProcessCodeIdentity = {
  identity: DaemonCodeIdentity
  executablePath: string | null
}

function executablePathFromDisplay(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('Executable=')) {
      return line.slice('Executable='.length).trim() || null
    }
  }
  return null
}

export function classifyCodesignDisplayOutput(
  output: string,
  code: number | null
): DaemonCodeIdentity {
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('Executable=')) {
      const executablePath = line.slice('Executable='.length).trim()
      if (executablePath.length > 0) {
        return PARKED_BUNDLE_PATTERN.test(executablePath) ? 'parked' : 'resolved'
      }
    }
  }
  return code !== 0 && UNLINKED_EXECUTABLE_PATTERN.test(output) ? 'unresolvable' : 'probe-failed'
}

function display(pid: number, timeoutMs: number, signal?: AbortSignal): Promise<ProcessResult> {
  return runProcess({
    program: '/usr/bin/codesign',
    args: ['--display', '--verbose=1', `+${pid}`],
    timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
    signal
  })
}

function identityFromDisplay(result: ProcessResult): MacProcessCodeIdentity {
  // codesign writes both the display fields and its diagnostics to stderr.
  const output = `${result.stderr}\n${result.stdout}`
  return {
    identity: classifyCodesignDisplayOutput(output, result.code),
    executablePath:
      result.code === 0 && !result.outputTruncated ? executablePathFromDisplay(output) : null
  }
}

async function probe(pid: number): Promise<MacProcessCodeIdentity> {
  try {
    const result = await display(pid, CODESIGN_TIMEOUT_MS)
    // A killed codesign can still have printed a path; that half-written display proves nothing.
    return result.timedOut
      ? { identity: 'probe-failed', executablePath: null }
      : identityFromDisplay(result)
  } catch {
    return { identity: 'probe-failed', executablePath: null }
  }
}

/** Says nothing about the code it looked at. */
export class MacCheckTimeoutError extends Error {}

export type PatientProbe = { timeoutMs: number; signal: AbortSignal }

/** For work nobody waits on: running out of time is an error of its own. */
export async function inspectOwnMacCodeIdentityPatiently({
  timeoutMs,
  signal
}: PatientProbe): Promise<MacProcessCodeIdentity> {
  const result = await display(process.pid, timeoutMs, signal)
  signal.throwIfAborted()
  if (result.timedOut) {
    throw new MacCheckTimeoutError(`codesign --display timed out (limit ${timeoutMs} ms)`)
  }
  return identityFromDisplay(result)
}

// Share concurrent probes for one PID without caching completed results.
let inFlight: { pid: number; pending: Promise<MacProcessCodeIdentity> } | null = null

/** Read fresh on every ask: a parked bundle can be deleted mid-run, flipping `parked` to `unresolvable`. */
export function inspectMacProcessCodeIdentity(
  pid: number | null | undefined
): Promise<MacProcessCodeIdentity> {
  if (process.platform !== 'darwin' || !pid || !Number.isSafeInteger(pid) || pid <= 0) {
    return Promise.resolve({ identity: 'probe-failed', executablePath: null })
  }
  if (inFlight?.pid !== pid) {
    const entry = { pid, pending: probe(pid) }
    inFlight = entry
    void entry.pending.then(() => {
      if (inFlight === entry) {
        inFlight = null
      }
    })
  }
  return inFlight.pending
}

export async function getDaemonMacCodeIdentity(
  pid: number | null | undefined
): Promise<DaemonCodeIdentity> {
  return (await inspectMacProcessCodeIdentity(pid)).identity
}
