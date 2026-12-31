/** What liveness does after a supervised connect fails: the refusal's verdict, or the incumbent's arm. */
import type { WslOrcadConnection } from '../connection/wsl-orcad-connection-types'
import {
  isNoBootRefusal,
  WslDistroConfirmedStoppedError
} from '../connection/wsl-orcad-connection-errors'

export type FailedSupervisedConnect = {
  /** The connect's generation is still the entry's. */
  current: () => boolean
  /** Whether `ensure` returned, so the failure came from arming its connection. */
  deployed: boolean
  incumbent: WslOrcadConnection | null
  armIncumbent: (incumbent: WslOrcadConnection) => Promise<void>
  /** A confirmed stop: publish it, retire the listener, and wait for the running edge. */
  onStopped: () => Promise<void>
  verify: () => void
}

/**
 * Liveness, never the refused poll, gives the verdict, and a server an arm left unwatched is
 * verified, never orphaned. Settles without throwing, so the connect's own error is the one its
 * caller sees.
 */
export async function settleFailedSupervisedConnect(
  error: unknown,
  failed: FailedSupervisedConnect
): Promise<void> {
  if (!failed.current()) {
    return
  }
  if (failed.deployed) {
    return settleFailedArm(error, failed)
  }
  if (isNoBootRefusal(error)) {
    // Refused before the arm: nothing new was deployed, and its connector defers to the running edge.
    return failed.verify()
  }
  // Rejected updates may leave the incumbent serving; keep it watched.
  if (!failed.incumbent) {
    return
  }
  try {
    await failed.armIncumbent(failed.incumbent)
  } catch (armError) {
    if (!isNoBootRefusal(armError)) {
      console.warn('[wsl] watching the serving orcad after a failed connect failed:', armError)
    }
    if (failed.current()) {
      await settleFailedArm(armError, failed)
    }
  }
}

/**
 * Only a running list that dropped the distro proves a stop: then the deployed listener retires, as
 * on a watched stop. A fence that heard a stop note (a guest shell's exit, a holder's) proves none,
 * and an unverifiable read or a failed identity read or watch leaves the server unwatched, so each
 * goes to a verify.
 */
async function settleFailedArm(error: unknown, failed: FailedSupervisedConnect): Promise<void> {
  if (!(error instanceof WslDistroConfirmedStoppedError)) {
    return failed.verify()
  }
  await failed.onStopped().catch((retireError: unknown) => {
    console.warn('[wsl] retiring the listener of a stopped distro failed:', retireError)
  })
}
