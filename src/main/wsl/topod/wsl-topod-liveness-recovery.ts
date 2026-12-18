/** C4 recovery uses bounded relaunch backoff, then census before publishing terminal verdicts. Recovery is never a user action, so it needs a confirmed-running distro and never boots one (E9). */
import { TopodHostUnsupportedError } from '../../topod/diagnostics/topod-host-unavailable'
import {
  TopodManagedIdentityError,
  TopodManagedPairingRejectedError
} from '../../managed-server/lifecycle/topod-managed-tunnel-identity'
import type { TopodTerminalCensus } from '../../../shared/remote-runtime/topod-lifecycle/topod-terminal-census'
import { wslHostStatusDetailText } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslRunningDistrosRead } from '../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslTopodConnection } from './wsl-topod-connection-types'
import type { WslTopodConnectOptions } from './wsl-topod-connection'
import type { WslTopodConnectionStatus } from './wsl-topod-connection-status'
import type { WslLivenessVerdict } from './wsl-topod-liveness-verdict'
import type { WslTopodReconnectBackoff } from './wsl-topod-reconnect-backoff'
import { openWslConnectStopFence } from './wsl-topod-connect-stop-fence'
import {
  assertBackgroundStillRunning,
  holdBackgroundStopFence
} from './wsl-topod-background-stop-fences'

export type WslTopodRecoveryReason = 'topod-exited' | 'distro-restarted' | 'distro-stopped'

export type WslTopodRecoveryContext = {
  distro: string
  backoff: WslTopodReconnectBackoff
  now: () => number
  /** False once the distro stopped being supervised or a newer recovery took over. */
  current: () => boolean
  wait: (delayMs: number) => Promise<void>
  publish: (status: WslTopodConnectionStatus) => void
  ensure: (options: WslTopodConnectOptions) => Promise<WslTopodConnection>
  collectCensus: (connection: WslTopodConnection) => Promise<TopodTerminalCensus>
  /** Records the new topod's identity and holds a fresh watch. */
  arm: (connection: WslTopodConnection) => Promise<void>
  readRunning: () => Promise<WslRunningDistrosRead>
}

/** Ends ready, failed, or with the verdict the background gate found instead (returned). */
export async function recoverWslTopod(
  context: WslTopodRecoveryContext,
  reason: WslTopodRecoveryReason
): Promise<WslLivenessVerdict | null> {
  const terminals = reason === 'topod-exited' ? 'unverifiable' : 'exited'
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
    // the reconnect's own fence ended, and a stop heard since the read must refuse it (E9).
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
      // Recount before marking terminals; the daemon may have preserved all sessions across topod loss.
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
      // Provably final (unsupported distro, changed account, sealed refusals); an unclassified `foreign` answer may be a restart, so it backs off.
      if (
        error instanceof TopodHostUnsupportedError ||
        error instanceof TopodManagedPairingRejectedError ||
        (error instanceof TopodManagedIdentityError &&
          (error.sealed || error.kind === 'replaced-server'))
      ) {
        context.publish({ state: 'failed', reason: error.message, terminals })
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
