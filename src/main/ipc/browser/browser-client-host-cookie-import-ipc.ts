import { BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { browserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserCookieImportResult } from '#shared/browser/workspaces/browser-workspace-types'
import {
  importCookieFileIntoClientRoutePartition,
  importCookiesIntoClientRoutePartition
} from '../../browser/cookies/client-route/browser-client-route-cookie-import'
import { pickCookieFile } from '../../browser/cookies/imports/cookie-file-picker'
import { parseCookieImportSites } from '#shared/browser/cookies/cookie-import-sites'
import { isTeamBrowserCookieImportBlocked } from '../../browser/browser-team-policy'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

type ClientHostCookieImportTargetArgs = {
  environmentId: string
  profileId: string
  /** The server's metadata for profileId; checked in main like page creation checks it. */
  profile?: unknown
  /** Set when a page imports into its own jar. */
  browserPageId?: unknown
}

function clientHostCookieImportTarget(args: ClientHostCookieImportTargetArgs) {
  return {
    environmentId: args.environmentId,
    browserProfileId: args.profileId,
    ...(args.profile ? { profile: args.profile } : {}),
    ...(typeof args.browserPageId === 'string' && args.browserPageId.length > 0
      ? { browserPageId: args.browserPageId }
      : {})
  }
}

export function registerClientHostCookieImportHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    for (const channel of [
      'browser:session:importFromBrowserForClientHost',
      'browser:session:importCookiesForClientHost'
    ]) {
      ipcMain.removeHandler(channel)
    }
  }

  // Client-hosted pages import this desktop's logins, or the server's own when the person picks them.
  ipc.handle(
    'browser:session:importFromBrowserForClientHost',
    async (
      event,
      args: ClientHostCookieImportTargetArgs & {
        browserFamily: string
        browserProfile?: string
        /** 'remote' reads the server's own browser; its cookies reach main only, never this renderer. */
        sourceMachine?: 'client' | 'remote'
        sites?: unknown
      }
    ): Promise<BrowserCookieImportResult | null> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return browserCookieImportFailure('notAuthorized')
      }
      if (isTeamBrowserCookieImportBlocked()) {
        return browserCookieImportFailure('blockedByTeamPolicy')
      }
      const sites = parseCookieImportSites(args.sites)
      if (!sites.ok) {
        return { ok: false, reason: sites.reason }
      }
      return importCookiesIntoClientRoutePartition({
        ...clientHostCookieImportTarget(args),
        browserFamily: args.browserFamily,
        browserProfile: args.browserProfile,
        sourceMachine: args.sourceMachine,
        ...(sites.sites ? { cookieImportOptions: { sites: sites.sites } } : {})
      })
    }
  )

  // The file comes from this desktop's picker, so no remote path is ever read here.
  ipc.handle(
    'browser:session:importCookiesForClientHost',
    async (
      event,
      args: ClientHostCookieImportTargetArgs
    ): Promise<BrowserCookieImportResult | null> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return browserCookieImportFailure('notAuthorized')
      }
      if (isTeamBrowserCookieImportBlocked()) {
        return browserCookieImportFailure('blockedByTeamPolicy')
      }
      const parent = BrowserWindow.fromWebContents(event.sender)
      return importCookieFileIntoClientRoutePartition(clientHostCookieImportTarget(args), () =>
        pickCookieFile(parent)
      )
    }
  )
}
