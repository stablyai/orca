import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '#shared/app-lifecycle/launch/single-instance-exit-code'
import { SERVE_EXIT_BIND_ADDRESS_MISSING } from '#shared/remote-runtime/orcad-lifecycle/orcad-bind-address'
import { orcadStaleLockReclaimCommand } from '#shared/remote-runtime/orcad-lifecycle/orcad-stale-lock-reclaim'

/** The log line for an exit the supervisor waits out, or null for one it counts as a failure. */
export function supervisedStandbyNotice(
  code: number,
  userDataPath: string
): ((delaySeconds: number) => string) | null {
  if (code === SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE) {
    return (delaySeconds) =>
      `[serve] Another Orca serves this profile, or holds it and cannot be shown to have stopped; checking again in ${delaySeconds}s.${process.platform === 'linux' ? ` If its message says it may have stopped, \`${orcadStaleLockReclaimCommand(userDataPath, null)}\` checks it.` : ''}`
  }
  return code === SERVE_EXIT_BIND_ADDRESS_MISSING
    ? (delaySeconds) =>
        `[serve] This machine does not have the --bind address yet; checking again in ${delaySeconds}s.`
    : null
}
