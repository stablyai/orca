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
    async (event, args: { recoveryId?: unknown }) => {
      const recoveryId = targetId(args?.recoveryId)
      if (!isTrustedBrowserRenderer(event.sender) || !recoveryId) {
        return false
      }
      return recoverClientRouteCookies(recoveryId, event.sender.id).catch(() => false)
    }
  )

  // The jar a server profile's This-device pages use.
  ipc.handle(
    'browser:session:clearCookiesForClientHost',
    async (event, args: { environmentId?: unknown; profileId?: unknown }): Promise<boolean> => {
      const environmentId = targetId(args?.environmentId)
      const profileId = targetId(args?.profileId)
      if (!isTrustedBrowserRenderer(event.sender) || !environmentId || !profileId) {
        return false
      }
      return clearClientRouteProfileCookies(environmentId, profileId).catch(() => false)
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
