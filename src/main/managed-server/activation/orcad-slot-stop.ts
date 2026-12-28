import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_PID_FILENAME } from '../install/orcad-remote-host-support'
import {
  parseOrcadStopOutcome,
  stopOrcadCommand,
  type OrcadStopOutcome
} from '../install/orcad-remote-process-control'
import { canPairBunServer } from '../host-state/bun-server-host-support'
import { execOrcadRemote } from '../install/orcad-remote-runtime-control'
import type { OrcadSlotOptions } from './orcad-recovery-slot'

export const ORCAD_SLOT_STOP_WAIT_SECONDS = 20

/** `justLaunched` only for a slot this run started; otherwise the readiness PID must agree. */
export async function stopOrcadSlot(
  options: OrcadSlotOptions,
  remoteDir: string,
  justLaunched: boolean,
  expectedPid?: number
): Promise<OrcadStopOutcome> {
  return parseOrcadStopOutcome(
    await execOrcadRemote(
      options,
      stopOrcadCommand(
        options.host,
        remoteDir,
        justLaunched
          ? {
              waitSeconds: ORCAD_SLOT_STOP_WAIT_SECONDS,
              justLaunched: true,
              nodePath: options.nodePath,
              ...(expectedPid !== undefined ? { expectedPid } : {})
            }
          : { waitSeconds: ORCAD_SLOT_STOP_WAIT_SECONDS, nodePath: options.nodePath }
      )
    )
  )
}

/** Kills a Bun server that outlasts its stop, once the host shows the PID still runs this slot; never a Node one. */
export async function stopOrcadSlotKillingStuckBun(
  options: OrcadSlotOptions,
  remoteDir: string,
  expectedPid: number | undefined
): Promise<OrcadStopOutcome> {
  const stopped = await stopOrcadSlot(options, remoteDir, true, expectedPid)
  if (stopped !== 'still-running' || expectedPid === undefined || !canPairBunServer(options.host)) {
    return stopped
  }
  // Its own command: one that waited out the stop first could reach the exec timeout.
  return parseOrcadStopOutcome(
    await execOrcadRemote(
      options,
      stopOrcadCommand(options.host, remoteDir, {
        waitSeconds: 0,
        justLaunched: true,
        expectedPid,
        nodePath: options.nodePath,
        killBunAfterWait: true
      })
    )
  )
}

/** An app that quit mid-switch leaves a hung Bun server no readiness to stop it by; its PID file still names it. */
export async function stopInterruptedBunSlot(
  options: OrcadSlotOptions,
  remoteDir: string
): Promise<OrcadStopOutcome> {
  const inSlot = (name: string): string =>
    quotePosixShell(joinRemotePath(options.host, remoteDir, name))
  const pid = await execOrcadRemote(
    options,
    `[ -x ${inSlot(ORCAD_STANDALONE_POSIX_EXECUTABLE)} ] && cat ${inSlot(ORCAD_PID_FILENAME)} 2>/dev/null || true`
  )
  return /^\d+$/u.test(pid.trim())
    ? stopOrcadSlotKillingStuckBun(options, remoteDir, Number(pid))
    : 'unknown'
}
