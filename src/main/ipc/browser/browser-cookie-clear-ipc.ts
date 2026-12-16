import { boundLocalSshBrowserPartition } from '../../browser/routing/local-host-partitions/local-ssh-browser-partition-bindings'
import { isBrowserRoutePartitionRetiring } from '../../browser/routing/partitions/browser-route-partition-retirement-gate'
import { readSessionCookieRestoreDetail } from '../../browser/cookies/session-restore/browser-session-cookie-save-now'
import { recoverClientRouteCookies } from '../../browser/cookies/client-route/browser-client-route-cookie-recovery'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import { clearClientRouteProfileCookies } from '../../browser/cookies/client-route/browser-client-route-cookie-clear'
import { clearSshRouteProfileCookies } from '../../browser/cookies/route-partition/browser-route-partition-cookie-clear'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const MAX_TARGET_ID_LENGTH = 256

/** A renderer-named host or profile id; main derives the jar from it, never takes a partition. */
function targetId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TARGET_ID_LENGTH
    ? value
    : null
}

/** Settings' Clear cookies: one profile's jar on the selected host, cleared on this computer. */
export function registerCookieClearHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    for (const channel of [
      'browser:session:clearCookies',
      'browser:session:clearCookiesForClientHost',
      'browser:session:recoverRouteCookies',
      'browser:session:clearCookiesForSshHost'
    ]) {
      ipcMain.removeHandler(channel)
    }
  }

  ipc.handle(
    'browser:session:clearCookies',
    async (event, args: { profileId?: unknown }): Promise<boolean> => {
      const profileId = targetId(args?.profileId)
      if (!isTrustedBrowserRenderer(event.sender) || !profileId) {
        return false
      }
      return browserSessionRegistry.clearProfileSessionCookies(profileId)
    }
  )

  ipc.handle(
    'browser:session:recoverRouteCookies',
    async (event, args: { recoveryId?: unknown; profileId?: unknown; sshTargetId?: unknown }) => {
      const recoveryId = targetId(args?.recoveryId)
      if (!isTrustedBrowserRenderer(event.sender) || !recoveryId) {
        return false
      }
      if (args.profileId !== undefined) {
        const profileId = targetId(args.profileId)
        const ssh = targetId(args.sshTargetId)
        if (!profileId || (args.sshTargetId !== undefined && !ssh)) {
          return false
        }
        const partition = ssh
          ? boundLocalSshBrowserPartition(ssh, profileId)
          : browserSessionRegistry.getProfile(profileId)?.partition
        // Check the original failure immediately before reserving the clear, with no intervening await.
        if (
          !partition ||
          isBrowserRoutePartitionRetiring(partition) ||
          readSessionCookieRestoreDetail(partition).recoveryId !== recoveryId
        ) {
          return false
        }
        return ssh
          ? clearSshRouteProfileCookies(ssh, profileId).catch(() => false)
          : browserSessionRegistry.clearProfileSessionCookies(profileId)
      }
      return recoverClientRouteCookies(recoveryId, event.sender.id).catch(() => false)
    }
  )

  // The jar a server profile's This-device pages use.
  ipc.handle(
    'browser:session:clearCookiesForClientHost',
    async (
      event,
      args: { environmentId?: unknown; profileId?: unknown; pairingRevision?: unknown }
    ): Promise<boolean | 'not-applicable'> => {
      const environmentId = targetId(args?.environmentId)
      const profileId = targetId(args?.profileId)
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        !environmentId ||
        !profileId ||
        typeof args.pairingRevision !== 'number' ||
        !Number.isSafeInteger(args.pairingRevision)
      ) {
        return false
      }
      return clearClientRouteProfileCookies(environmentId, profileId, args.pairingRevision).catch(
        () => false
      )
    }
  )

  // An SSH host's jar lives on this computer, so it clears while the host is disconnected too.
  ipc.handle(
    'browser:session:clearCookiesForSshHost',
    async (event, args: { sshTargetId?: unknown; profileId?: unknown }): Promise<boolean> => {
      const sshTargetId = targetId(args?.sshTargetId)
      const profileId = targetId(args?.profileId)
      if (!isTrustedBrowserRenderer(event.sender) || !sshTargetId || !profileId) {
        return false
      }
      return clearSshRouteProfileCookies(sshTargetId, profileId).catch(() => false)
    }
  )
}
