/** Recovery uses bounded relaunch backoff, then census before publishing terminal verdicts. Recovery is never a user action, so it needs a confirmed-running distro and never boots one. */
import { OrcadHostUnsupportedError } from '../../../orcad/diagnostics/orcad-host-unavailable'
import { orcadLaunchBlockedCause } from '../../../managed-server/activation/orcad-launch-blocked'
import { wslConnectFailureStatus } from '../connection/wsl-orcad-connection-errors'
import {
  OrcadManagedIdentityError,
  OrcadManagedPairingRejectedError
} from '../../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import type { OrcadTerminalCensus } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { wslHostStatusDetailText } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslRunningDistrosRead } from '../../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../../discovery/wsl-distro-holder-record'
import type { WslOrcadConnection } from '../connection/wsl-orcad-connection-types'
import type { WslOrcadConnectOptions } from '../connection/wsl-orcad-connection'
import type { WslOrcadConnectionStatus } from '../connection/wsl-orcad-connection-status'
import type { WslLivenessVerdict } from './wsl-orcad-liveness-verdict'
import type { WslOrcadReconnectBackoff } from '../connection/wsl-orcad-reconnect-backoff'
import { openWslConnectStopFence } from '../connection/wsl-orcad-connect-stop-fence'
import {
  assertBackgroundStillRunning,
  holdBackgroundStopFence
} from '../wsl-orcad-background-stop-fences'

/**
 * Provably final (unsupported distro, changed account, sealed refusals, a launch check that won't
 * clear by itself); an unclassified `foreign` answer may be a restart, so it is retried.
 */
export function isFinalWslOrcadFailure(error: unknown): boolean {
  return (
    orcadLaunchBlockedCause(error)?.retry === false ||
    error instanceof OrcadHostUnsupportedError ||
    error instanceof OrcadManagedPairingRejectedError ||
    (error instanceof OrcadManagedIdentityError &&
      (error.sealed || error.kind === 'replaced-server'))
  )
}

export type WslOrcadRecoveryReason = 'orcad-exited' | 'distro-restarted' | 'distro-stopped'

export type WslOrcadRecoveryContext = {
  distro: string
  backoff: WslOrcadReconnectBackoff
  now: () => number
  /** False once the distro stopped being supervised or a newer recovery took over. */
  current: () => boolean
  wait: (delayMs: number) => Promise<void>
  publish: (status: WslOrcadConnectionStatus) => void
  ensure: (options: WslOrcadConnectOptions) => Promise<WslOrcadConnection>
  collectCensus: (connection: WslOrcadConnection) => Promise<OrcadTerminalCensus>
  /** Records the new orcad's identity and holds a fresh watch. */
  arm: (connection: WslOrcadConnection) => Promise<void>
  readRunning: () => Promise<WslRunningDistrosRead>
}

/** Ends ready, failed, or with the verdict the background gate found instead (returned). */
export async function recoverWslOrcad(
  context: WslOrcadRecoveryContext,
  reason: WslOrcadRecoveryReason
): Promise<WslLivenessVerdict | null> {
  const terminals = reason === 'orcad-exited' ? 'unverifiable' : 'exited'
  for (;;) {
    const decision = context.backoff.next(context.now())
    if (decision.kind === 'give-up') {
      const gaveUp = wslHostStatusDetailText('restartGaveUp', {
        distro: context.distro,
        count: decision.attempts
      })
      context.publish({
        state: 'failed',
        reason: gaveUp.text,
        reasonCode: gaveUp.code,
        reasonParams: gaveUp.params,
        terminals
      })
      return null
    }
    const reconnecting = {
      state: 'reconnecting',
      reason,
      attempt: decision.attempt,
      terminals
    } as const
    context.publish({ ...reconnecting, retryInMs: decision.delayMs })
    await context.wait(decision.delayMs)
    if (!context.current()) {
      return null
    }
    // Held from the running read through the census and arm: the census dials the listener after
    // the reconnect's own fence ended, and a stop heard since the read must refuse it.
    const fence = openWslConnectStopFence(context.distro)
    holdBackgroundStopFence(context.distro, fence)
    // A dial `wsl --terminate` killed returns before its stop note: past one, prove the distro runs.
    const assertRunning = async (): Promise<void> => {
      fence.assertNotStopped()
      await assertBackgroundStillRunning(context.distro)
    }
    try {
      const gate = backgroundRecoveryGate(await context.readRunning(), context.distro)
      if (gate || !context.current()) {
        return gate
      }
      const connection = await context.ensure({
        status: {
          pending: { ...reconnecting, retryInMs: null },
          ready: { ...reconnecting, reason: 'census', retryInMs: null }
        }
      })
      if (!context.current()) {
        return null
      }
      await assertRunning()
      // Recount before marking terminals; the daemon may have preserved all sessions across orcad loss.
      const census = await context.collectCensus(connection)
      // A refused census dial reads as unverifiable; a stop heard during it is no ready host, and
      // arming (watch, heartbeat, backoff reset) must not run against a stopped distro.
      await assertRunning()
      await context.arm(connection)
      await assertRunning()
      if (context.current()) {
        context.publish({ state: 'ready', census })
      }
      return null
    } catch (error) {
      console.warn(
        `[wsl] reconnect to ${context.distro} failed:`,
        error instanceof Error ? error.message : error
      )
      if (!context.current()) {
        return null
      }
      if (isFinalWslOrcadFailure(error)) {
        // A deferred update keeps its Update/Force hints.
        context.publish({ ...wslConnectFailureStatus(error), terminals })
        return null
      }
    } finally {
      fence.dispose()
    }
  }
}

/** null lets a background recovery go ahead: the distro is confirmed running. */
export function backgroundRecoveryGate(
  running: WslRunningDistrosRead,
  distro: string
): WslLivenessVerdict | null {
  if (running.status !== 'confirmed') {
    return { kind: 'unverifiable', reason: 'running-list-unavailable' }
  }
  const key = wslDistroHolderKey(distro)
  return running.distros.some((candidate) => wslDistroHolderKey(candidate) === key)
    ? null
    : { kind: 'distro-stopped', corroborated: false }
}
