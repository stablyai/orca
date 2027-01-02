import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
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
} from '#shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { ipcMain, webContents } from 'electron'
import { normalizeBrowserGuestSrc } from '#shared/browser/extensions/browser-extension-url'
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
import {
  canReleaseDocPreview,
  trackDocPreviewVisibility
} from '../../browser/document-preview/doc-preview-retention'
import { hasOpenBrowserPages } from '../../browser/guest-lifecycle/browser-page-partition-presence'
import { browserRouteSessionRegistry } from '../../browser/routing/sessions/browser-route-session-runtime'
import { isLocalSshBrowserPartition } from '../../browser/routing/local-host-partitions/local-ssh-browser-partitions'
import { isBrowserRoutePartitionRetiring } from '../../browser/routing/partitions/browser-route-partition-retirement-gate'
import {
  deferBrowserPageAttach,
  waitForBrowserPageRestore
} from '../../browser/guest-lifecycle/browser-page-attach'
import { resolveBrowserPageAttachReferrer } from '../../browser/guest-lifecycle/browser-page-initial-referrer'
import {
  CookieClearInProgress,
  CookieRestoreTimeout
} from '../../browser/sessions/profiles/browser-session-lazy-init-state'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import {
  freeBrowserClientPageGuest,
  wakeBrowserClientPage
} from '../../browser/client-pages/lifecycle/browser-client-page-memory-registry'
import { setGuestHtmlFullscreenVisibility } from '../../window/presentation/webview-html-fullscreen-escape'

const completedDiscards = new WeakMap<Electron.WebContents, Map<number, string>>()

export function registerBrowserGuestDiscardHandlers(registrar: IpcHandleRegistrar): void {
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
    const isDoc = isWorkspaceDocPageId(report.browserPageId)
    // Host-side drafts never reach the guest's form observer. Keep fullscreen visibility literal.
    const policy = isDoc && report.documentToolsActive ? { ...report, visible: null } : report
    const guest = isDoc
      ? getWorkspaceDocPageGuest(report.browserPageId, event.sender.id)
      : browserManager.getAuthorizedGuest(report.browserPageId, event.sender.id)
    if (
      guest?.id === report.webContentsId &&
      scheduler.report(policy, event.sender.id, (request) => {
        // A cached frame veto can refuse the request in the renderer before reservation.
        const current = browserManager.getAuthorizedGuest(request.browserPageId, event.sender.id)
        if (current?.id === request.webContentsId) {
          noteBrowserGuestIdleDiscard(current)
        }
        event.sender.send('browser:guest-idle-discard-due', request)
      })
    ) {
      if (isDoc) {
        trackDocPreviewVisibility(guest, policy.visible)
      }
      setBrowserGuestSemanticVisibility(guest, report.visible)
      setGuestHtmlFullscreenVisibility(guest, report.visible)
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
  registrar.handle('browser:preparePageAttach', async (event, args: Record<string, unknown>) => {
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
    let isRoute = browserSessionRegistry.profileIdForPartition(args.partition) === null
    if (
      isRoute &&
      !browserRouteSessionRegistry.isAllowedPartition(args.partition) &&
      !isLocalSshBrowserPartition(args.partition) &&
      (await browserSessionRegistry.retryHydrateIfIncomplete())
    ) {
      isRoute = browserSessionRegistry.profileIdForPartition(args.partition) === null
    }
    if (
      isRoute &&
      (isBrowserRoutePartitionRetiring(args.partition) ||
        (!browserRouteSessionRegistry.isAllowedPartition(args.partition) &&
          !isLocalSshBrowserPartition(args.partition)))
    ) {
      throw new Error('browser_page_partition_unavailable')
    }
    const req = args.requested === true
    const ref = resolveBrowserPageAttachReferrer(args.referrerToken, event.sender.id, url, req)
    const marker = prepareBrowserPageAttach(
      args.browserPageId,
      event.sender.id,
      args.partition,
      url,
      req,
      ref.httpReferrer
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
          ref.consume()
          return marker
        }
        await whenBrowserPartitionReadyForPage(args.partition, { skipSessionInit: true })
      }
      // A cookie clear can start while extensions are loading or between prepares.
      if (!isRoute && browserSessionRegistry.needsSessionInitialization(args.partition)) {
        await browserSessionRegistry.ensureSessionInitialized(args.partition)
      }
      ref.consume()
      return marker
    } catch (error) {
      if (error instanceof CookieClearInProgress) {
        ref.release()
        deferBrowserPageAttach(marker, error.cleared)
      } else if (error instanceof CookieRestoreTimeout) {
        ref.release()
        deferBrowserPageAttach(marker, error.restore)
      } else {
        ref.consume()
        throw error
      }
      return { pendingRestore: marker }
    }
  })
  registrar.handle('browser:waitForPageRestore', (event, marker: unknown) =>
    isTrustedBrowserRenderer(event.sender) && typeof marker === 'string'
      ? waitForBrowserPageRestore(marker, event.sender.id)
      : false
  )
  ipcMain.removeAllListeners('browser:reserveGuestDiscard')
  registrar.handle(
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
        if (isWorkspaceDocPageId(browserPageId)) {
          // The document's pane owns its guest. It unmounts only after the fresh frame challenge.
          committed =
            policyToken?.rendererId === event.sender.id &&
            (await canReleaseDocPreview(guest)) &&
            getWorkspaceDocPageGuest(browserPageId, event.sender.id) === guest &&
            scheduler.admit(browserPageId, webContentsId, policyToken)
          return committed
        }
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
  registrar.handle(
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
  registrar.handle(
    'browser:wakeClientPage',
    (
      event,
      args: { browserPageId?: unknown; pageHostGeneration?: unknown; freedOnly?: unknown }
    ) => {
      const gen = args?.pageHostGeneration
      const freedOnly = args?.freedOnly
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        typeof args?.browserPageId !== 'string' ||
        (gen !== undefined && (typeof gen !== 'number' || !Number.isSafeInteger(gen) || gen < 1)) ||
        (freedOnly !== undefined && typeof freedOnly !== 'boolean')
      ) {
        return false
      }
      ensureBrowserClientPageRendererAttached(event.sender)
      return wakeBrowserClientPage(args.browserPageId, event.sender.id, gen, freedOnly === true)
    }
  )
  registrar.handle(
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
