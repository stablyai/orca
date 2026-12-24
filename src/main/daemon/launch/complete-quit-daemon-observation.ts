import type { ParsedDaemonPid } from '../endpoint/identity/daemon-pid-file-parse'
import { inspectDaemonProcessIdentity } from '../endpoint/identity/daemon-pid-identity'
import { inspectProcessLiveness } from '../endpoint/identity/daemon-process-inspection'

export type DaemonObservation = Pick<
  ParsedDaemonPid,
  'pid' | 'startedAtMs' | 'launchNonce' | 'launchSocketPath' | 'launchTokenPath'
> &
  Partial<Pick<ParsedDaemonPid, 'linuxStartTicks' | 'bootId'>> & {
    socketPath: string
    tokenPath: string
  }

export type DaemonObservations = Map<string, DaemonObservation>

export function observeDaemon(
  observed: DaemonObservations,
  observation: DaemonObservation
): string {
  const { pid, startedAtMs, launchNonce, socketPath, tokenPath } = observation
  const key = JSON.stringify([pid, startedAtMs, launchNonce, socketPath, tokenPath])
  observed.set(key, observation)
  return key
}

export async function daemonObservationEnded(observation: DaemonObservation): Promise<boolean> {
  const { pid, launchNonce, socketPath, tokenPath, launchSocketPath, launchTokenPath } = observation
  return (
    inspectProcessLiveness(pid).status === 'exited' ||
    (await inspectDaemonProcessIdentity(
      pid,
      socketPath,
      tokenPath,
      observation,
      launchSocketPath,
      launchTokenPath,
      undefined,
      // Older daemons run without a nonce argument, so only a different one proves PID reuse.
      launchNonce ?? undefined
    )) === 'mismatch'
  )
}
