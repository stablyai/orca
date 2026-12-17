/** What liveness does after a supervised connect fails: the refusal's verdict, or the incumbent's arm. */
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import { isNoBootRefusal, WslDistroNotRunningError } from './wsl-orcad-connection-errors'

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
 * A no-boot refusal leaves the verdict to liveness, never to the refused poll: an arm that read the
 * distro stopped retires the listener it deployed, as a watched stop does; an unverifiable read is
 * verified. Settles without throwing, so the connect's own error is the one its caller sees.
 */
export async function settleFailedSupervisedConnect(
  error: unknown,
  failed: FailedSupervisedConnect
): Promise<void> {
  if (!failed.current()) {
    return
  }
  if (isNoBootRefusal(error)) {
    // A refusal before the arm deployed nothing new; its connector defers to the running edge.
    return failed.deployed && error instanceof WslDistroNotRunningError
      ? failed.onStopped()
      : failed.verify()
  }
  // Rejected updates may leave the incumbent serving; keep it watched.
  if (!failed.incumbent || failed.deployed) {
    return
  }
  try {
    await failed.armIncumbent(failed.incumbent)
  } catch (armError) {
    if (!isNoBootRefusal(armError)) {
      console.warn('[wsl] watching the serving orcad after a failed connect failed:', armError)
    } else if (failed.current()) {
      await (armError instanceof WslDistroNotRunningError ? failed.onStopped() : failed.verify())
    }
  }
}
