import type { TopodManagedRestartResult } from '../../../shared/remote-runtime/topod-lifecycle/topod-managed-runtime'
import {
  topodLaunchSshSessionProbeCommand,
  parseTopodLaunchSshSession,
  recordsTopodLaunchSshSession,
  type TopodLaunchSshSession
} from '../install/topod-launch-ssh-session'
import { withManagedTopodLifecycle } from './topod-managed-lifecycle'
import {
  managedTopodInstallDir,
  managedTopodSlot,
  requireManagedTopodEnvironment,
  requireManagedTopodInfrastructure,
  resolveLinkedTopodContext
} from './topod-managed-runtime-context'
import { resolveTopodRemoteContext } from '../install/topod-remote-context'

import { rebuildTopodManagedTunnel } from './topod-managed-tunnel'
import { wakeStoppedManagedTopod } from './topod-managed-wake'
import { topodSlotDir } from '../activation/topod-recovery-slot'
import { execTopodRemote } from '../install/topod-remote-runtime-control'
import { collectManagedTerminalCensus } from './topod-terminal-census-client'
import { updateTerminalCounts } from '../activation/topod-fenced-stop'
import { stopIdleTopodForRestart } from './topod-idle-restart-stop'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

export async function readManagedTopodLaunchSshSession(
  userDataPath: string,
  environmentId: string
): Promise<TopodLaunchSshSession> {
  const { deployment } = await requireManagedTopodEnvironment(userDataPath, environmentId)
  const { connectionManager, targetStore } = requireManagedTopodInfrastructure()
  const target = targetStore.getTarget(deployment.sshTargetId)
  // Background checks must not reconnect hosts the user left.
  const connection =
    target && connectionManager.getState(target.id)?.status === 'connected'
      ? (connectionManager.getConnection(target.id) ?? null)
      : null
  if (!target || !connection) {
    return 'unverifiable'
  }
  const context = await resolveTopodRemoteContext(target, connection)
  if (!recordsTopodLaunchSshSession(context.host)) {
    return 'not-applicable'
  }
  const active = context.activationRecord.active
  if (!active) {
    return 'not-recorded'
  }
  return parseTopodLaunchSshSession(
    await execTopodRemote(
      { conn: context.connection, host: context.host },
      topodLaunchSshSessionProbeCommand(
        context.host,
        managedTopodInstallDir(context, active),
        context.userDataDir
      )
    )
  )
}

/** Restart only without terminals: surviving daemons retain the old SSH-session attribution. */
export async function restartManagedTopodEnvironment(
  userDataPath: string,
  selector: string
): Promise<TopodManagedRestartResult> {
  return await withManagedTopodLifecycle(
    userDataPath,
    selector,
    async ({ environment, deployment }) => {
      const context = await resolveLinkedTopodContext(environment, deployment)
      if (!context.activationRecord.active) {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        return {
          outcome: 'not-restarted',
          reason: translate(
            'settings.recoverServer.errors.noActivatedServer',
            'This host has no activated Topo server.'
          )
        }
      }
      const counts = updateTerminalCounts((options) =>
        collectManagedTerminalCensus(
          userDataPath,
          environment,
          context.activationRecord,
          undefined,
          options
        )
      )
      // Reject live terminals before waiting for the host lock.
      const census = await counts.countFirst()
      if (census.liveSessions !== 0) {
        return {
          outcome: 'terminals-running',
          liveSessions: census.liveSessions,
          liveRelays: census.liveRelays
        }
      }
      const slot = managedTopodSlot(context, deployment.remotePort)
      const stopped = await stopIdleTopodForRestart(slot, counts)
      if (stopped.state === 'terminals-running') {
        return {
          outcome: 'terminals-running',
          liveSessions: stopped.liveSessions,
          liveRelays: stopped.liveRelays
        }
      }
      if (stopped.state === 'kept') {
        return { outcome: 'not-restarted', reason: stopped.reason }
      }
      // Wake even when daemon retirement failed: the stopped server cannot serve clients.
      const wake = await wakeStoppedManagedTopod(slot)
      if (wake.outcome !== 'started' && wake.outcome !== 'serving') {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        return {
          outcome: 'not-restarted',
          reason:
            wake.outcome === 'recovery-refused'
              ? wake.reason
              : translate(
                  'settings.recoverServer.errors.stoppedButDidNotStart',
                  'This host’s Topo server stopped but did not start again ({{outcome}}); reconnect to start it.',
                  { outcome: wake.outcome }
                )
        }
      }
      // Restart may bind a different port than the existing forward.
      await rebuildTopodManagedTunnel(userDataPath, environment.id)
      const dir = topodSlotDir(slot, stopped.version)
      if (stopped.state === 'daemon-kept') {
        // A retained daemon keeps old attribution, so preserve the warning.
        return { outcome: 'not-restarted', reason: stopped.reason }
      }
      const session = parseTopodLaunchSshSession(
        await execTopodRemote(
          slot,
          topodLaunchSshSessionProbeCommand(slot.host, dir, slot.userDataDir)
        )
      )
      if (session === 'exited') {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        return {
          outcome: 'not-restarted',
          reason: translate(
            'settings.recoverServer.errors.restartedEndedSshSession',
            'This host’s Topo server restarted, but its terminals still belong to an SSH session that has ended: its terminal daemon was still running, or this connection opens a new SSH session for each command. Turn on SSH connection reuse for this host if it is off, then restart again.'
          )
        }
      }
      return { outcome: 'restarted', environmentId: environment.id }
    }
  )
}
