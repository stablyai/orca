import {
  noteBrowserGuestIdleDiscard,
  setBrowserGuestSemanticVisibility,
  readBrowserGuestDiscardAdmission
} from '../../browser/guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { getBrowserPageIdleDiscard } from '../../browser/guest-lifecycle/browser-page-idle-discard'
import {
  BROWSER_GUEST_UNLOAD_TIMEOUT_MS,
  type BrowserGuestIdleDiscardToken,
  type BrowserGuestVisibilityReport,
  type BrowserGuestIdleDiscardRequest
} from '../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { ipcMain, webContents } from 'electron'
import { normalizeBrowserGuestSrc } from '../../../shared/browser/extensions/browser-extension-url'
import {
  prepareBrowserPageAttach,
  reserveBrowserPageDiscard,
  acknowledgeBrowserPageRemoval
} from '../../browser/guest-lifecycle/browser-page-memory'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { ensureBrowserClientPageRendererAttached } from '../../browser/client-pages/renderer/browser-client-page-renderer-runtime'
import {
  getWorkspaceDocPageGuest,
  isWorkspaceDocPageId
} from '../../browser/document-preview/doc-preview-guest-policy'
import { hasOpenBrowserPages } from '../../browser/guest-lifecycle/browser-page-partition-presence'
import { browserRouteSessionRegistry } from '../../browser/routing/sessions/browser-route-session-runtime'
import { isLocalSshBrowserPartition } from '../../browser/routing/local-host-partitions/local-ssh-browser-partitions'
import { isBrowserRoutePartitionRetiring } from '../../browser/routing/partitions/browser-route-partition-retirement-gate'
import {
  deferBrowserPageAttach,
  waitForBrowserPageRestore
} from '../../browser/guest-lifecycle/browser-page-attach'
import {
  CookieClearInProgress,
  CookieRestoreTimeout
} from '../../browser/sessions/profiles/browser-session-lazy-init-state'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import {
  cancelClientPageRelocationForSource,
  freeBrowserClientPageGuest,
  parseWakeClientPageRequest,
  wakeBrowserClientPageOutcome
} from '../../browser/client-pages/lifecycle/browser-client-page-memory-registry'
import { setGuestHtmlFullscreenVisibility } from '../../window/presentation/webview-html-fullscreen-escape'

const completedDiscards = new WeakMap<Electron.WebContents, Map<number, string>>()

export function registerBrowserGuestDiscardHandlers(): void {
  const scheduler = getBrowserPageIdleDiscard()
  ipcMain.removeAllListeners('browser:reportGuestVisibility')
  ipcMain.on('browser:reportGuestVisibility', (event, report: BrowserGuestVisibilityReport) => {
    if (
      !isTrustedBrowserRenderer(event.sender) ||
      typeof report?.browserPageId !== 'string' ||
      typeof report.webContentsId !== 'number' ||
      !Number.isSafeInteger(report.generation) ||
      (report.visible !== null && typeof report.visible !== 'boolean')
    ) {
      return
    }
    if (isWorkspaceDocPageId(report.browserPageId)) {
      const docGuest = getWorkspaceDocPageGuest(report.browserPageId, event.sender.id)
      if (docGuest?.id === report.webContentsId) {
        setGuestHtmlFullscreenVisibility(docGuest, report.visible)
      }
      return
    }
    const guest = browserManager.getAuthorizedGuest(report.browserPageId, event.sender.id)
    if (guest?.id === report.webContentsId) {
      if (report.visible === true) {
        cancelClientPageRelocationForSource(report.browserPageId, event.sender.id)
      }
      if (
        scheduler.report(report, event.sender.id, (request) => {
          // A cached frame veto can refuse the request in the renderer before reservation.
          const current = browserManager.getAuthorizedGuest(request.browserPageId, event.sender.id)
          if (current?.id === request.webContentsId) {
            noteBrowserGuestIdleDiscard(current)
          }
          event.sender.send('browser:guest-idle-discard-due', request)
        })
      ) {
        setBrowserGuestSemanticVisibility(guest, report.visible)
        setGuestHtmlFullscreenVisibility(guest, report.visible)
      }
    }
  })
  ipcMain.removeAllListeners('browser:refuseGuestIdleDiscard')
  ipcMain.on('browser:refuseGuestIdleDiscard', (event, request: BrowserGuestIdleDiscardRequest) => {
    if (
      isTrustedBrowserRenderer(event.sender) &&
      typeof request?.browserPageId === 'string' &&
      request.policyToken?.rendererId === event.sender.id
    ) {
      scheduler.refuse(request.browserPageId, request.webContentsId, request.policyToken)
    }
  })
  ipcMain.removeHandler('browser:preparePageAttach')
  ipcMain.handle(
    'browser:preparePageAttach',
    async (
      event,
      args: {
        browserPageId?: unknown
        partition?: unknown
        url?: unknown
        waited?: unknown
        retry?: unknown
        requested?: unknown
      }
    ) => {
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        typeof args?.browserPageId !== 'string' ||
        typeof args.partition !== 'string' ||
        typeof args.url !== 'string'
      ) {
        throw new Error('Invalid browser page attach')
      }
      const url = normalizeBrowserGuestSrc(args.url)
      if (!url) {
        throw new Error('Invalid browser page URL')
      }
      const isRoute = browserSessionRegistry.profileIdForPartition(args.partition) === null
      if (
        isRoute &&
        (isBrowserRoutePartitionRetiring(args.partition) ||
          (!browserRouteSessionRegistry.isAllowedPartition(args.partition) &&
            !isLocalSshBrowserPartition(args.partition)))
      ) {
        throw new Error('browser_page_partition_unavailable')
      }
      const marker = prepareBrowserPageAttach(
        args.browserPageId,
        event.sender.id,
        args.partition,
        url,
        args.requested === true
      )
      try {
        if (args.waited !== true) {
          if (!isRoute) {
            await browserSessionRegistry.ensureSessionInitialized(args.partition, {
              retryWait: args.retry === true
            })
          }
          const { whenBrowserPartitionReadyForPage } =
            await import('../../browser/extensions/profile-sessions/browser-extension-page-readiness')
          // Do not start extensions if the page was already closed while session init waited.
          if (!hasOpenBrowserPages(args.partition) || event.sender.isDestroyed()) {
            return marker
          }
          await whenBrowserPartitionReadyForPage(args.partition, { skipSessionInit: true })
        }
        // A cookie clear can start while extensions are loading or between prepares.
        if (!isRoute && browserSessionRegistry.needsSessionInitialization(args.partition)) {
          await browserSessionRegistry.ensureSessionInitialized(args.partition)
        }
        return marker
      } catch (error) {
        if (error instanceof CookieClearInProgress) {
          deferBrowserPageAttach(marker, error.cleared)
        } else if (error instanceof CookieRestoreTimeout) {
          deferBrowserPageAttach(marker, error.restore)
        } else {
          throw error
        }
        return { pendingRestore: marker }
      }
    }
  )
  ipcMain.removeHandler('browser:waitForPageRestore')
  ipcMain.handle('browser:waitForPageRestore', (event, marker: unknown) =>
    isTrustedBrowserRenderer(event.sender) && typeof marker === 'string'
      ? waitForBrowserPageRestore(marker, event.sender.id)
      : false
  )
  ipcMain.removeAllListeners('browser:reserveGuestDiscard')
  ipcMain.removeHandler('browser:reserveGuestDiscard')
  ipcMain.handle(
    'browser:reserveGuestDiscard',
    async (
      event,
      args: {
        browserPageId?: unknown
        webContentsId?: unknown
        policyToken?: BrowserGuestIdleDiscardToken
      }
    ) => {
      let committed = false
      try {
        if (
          !isTrustedBrowserRenderer(event.sender) ||
          typeof args?.browserPageId !== 'string' ||
          typeof args.webContentsId !== 'number'
        ) {
          return false
        }
        const guest = browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id)
        if (!guest || guest.id !== args.webContentsId) {
          return false
        }
        const { browserPageId, policyToken, webContentsId } = args
        const admitIdle = (): boolean => {
          const protection = readBrowserGuestDiscardAdmission(guest, true)
          noteBrowserGuestIdleDiscard(guest, protection)
          return protection.protection === 'discardable'
        }
        const admitted = (): boolean =>
          !event.sender.isDestroyed() &&
          browserManager.getAuthorizedGuest(browserPageId, event.sender.id) === guest &&
          (!policyToken ||
            (policyToken.rendererId === event.sender.id &&
              scheduler.admit(browserPageId, guest.id, policyToken) &&
              admitIdle())) &&
          !browserManager.isGuestMemoryProtected(browserPageId)
        committed =
          admitted() &&
          ((await reserveBrowserPageDiscard(browserPageId, guest, admitted)) ||
            (!guest.isDestroyed() &&
              (await freeBrowserClientPageGuest(browserPageId, guest, admitted))))
        if (committed && !event.sender.isDestroyed()) {
          const confirmed = completedDiscards.get(event.sender) ?? new Map<number, string>()
          completedDiscards.set(event.sender, confirmed)
          confirmed.set(webContentsId, browserPageId)
          setTimeout(
            () => confirmed.delete(webContentsId),
            BROWSER_GUEST_UNLOAD_TIMEOUT_MS + 2_000
          ).unref()
        }
        if (
          !committed &&
          !guest.isDestroyed() &&
          browserManager.readGuestDiscardProtection(browserPageId, guest).protection !==
            'discardable'
        ) {
          browserManager.invalidateGuestMemoryProtection(guest)
        }
      } catch {
        console.warn('[BrowserManager] Guest discard admission failed')
      } finally {
        if (
          !committed &&
          typeof args?.browserPageId === 'string' &&
          typeof args.webContentsId === 'number' &&
          args.policyToken?.rendererId === event.sender.id
        ) {
          scheduler.refuse(args.browserPageId, args.webContentsId, args.policyToken)
        }
      }
      return committed
    }
  )
  ipcMain.removeAllListeners('browser:acknowledgeGuestRemoval')
  ipcMain.removeHandler('browser:acknowledgeGuestRemoval')
  ipcMain.handle(
    'browser:acknowledgeGuestRemoval',
    (event, args: { browserPageId?: unknown; webContentsId?: unknown }) => {
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        typeof args?.browserPageId !== 'string' ||
        typeof args.webContentsId !== 'number'
      ) {
        return false
      }
      const confirmed = completedDiscards.get(event.sender)
      if (confirmed?.get(args.webContentsId) === args.browserPageId) {
        confirmed.delete(args.webContentsId)
        return true
      }
      const guest = webContents.fromId(args.webContentsId)
      return guest
        ? acknowledgeBrowserPageRemoval(args.browserPageId, guest, event.sender.id)
        : false
    }
  )
  ipcMain.removeHandler('browser:wakeClientPage')
  ipcMain.handle(
    'browser:wakeClientPage',
    (e, raw?: { browserPageId?: unknown; pageHostGeneration?: unknown; force?: unknown }) => {
      const req = isTrustedBrowserRenderer(e.sender) ? parseWakeClientPageRequest(raw) : null
      return req
        ? (ensureBrowserClientPageRendererAttached(e.sender),
          wakeBrowserClientPageOutcome(req.browserPageId, e.sender.id, req.pageHostGeneration, {
            force: req.force
          }))
        : ('unavailable' as const)
    }
  )
  ipcMain.removeHandler('browser:getGuestDiscardProtection')
  ipcMain.handle(
    'browser:getGuestDiscardProtection',
    (event, args: { browserPageId: string; webContentsId: number }) => {
      if (!isTrustedBrowserRenderer(event.sender) || typeof args?.browserPageId !== 'string') {
        return null
      }
      const guest = browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id)
      return guest && guest.id === args.webContentsId
        ? browserManager.readGuestDiscardProtection(args.browserPageId, guest)
        : null
    }
  )
}
