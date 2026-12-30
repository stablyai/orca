import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  hasAttachedBrowserClientPage,
  wakeBrowserClientPage
} from '../../host-guest/client-pages/browser-client-page-renderer-installation'
import {
  isBrowserClientPageDiscardPending,
  isBrowserClientPageFreed
} from '../../host-guest/client-pages/browser-client-page-freed-pages'
import {
  isBrowserClientPageContainerShown,
  whenBrowserClientPageContainerShown
} from '../../host-guest/client-pages/browser-client-page-paint-retention'
import { consumeBrowserPageDeferredNavigation } from '@/lib/browser/navigation/browser-page-deferred-navigation'
import { ensureBrowserClientHostOnRuntimeContact } from '@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach'
import { refreshWebRuntimeSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { observeRemoteOutcome } from '@/diagnostics/telemetry/remote-outcome-telemetry'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store/index'
import type { BrowserGuestMetadata } from '#shared/browser/guest-lifecycle/browser-guest-metadata'
import type { ClientHostedBrowserPagePaneProps } from '../../describe-page/browser-page-types'

/** What the Reload control asked for while the pane has no guest. */
export type ClientHostedMissingGuestIntent = 'stop' | 'reload'

// A Reload retry is pending until the pane's next wake claims it, then owned by that wake until it settles.
type RetryState = 'idle' | 'pending' | 'waking'

const UNAVAILABLE_CODE = 'browser_client_page_renderer_visible_page_unavailable'
const viewerListenersByEnv = new Map<string, Set<(viewer: unknown) => void>>()
let stopViewerBridge: (() => void) | null = null

const readHostViewer = (envId: string) =>
  (
    window.api?.runtimeEnvironments?.browserClientHostViewer?.(envId) ?? Promise.resolve(null)
  ).catch(() => null)

/** One shared preload viewer subscription routed by environmentId across all latched panes. */
function watchViewerReturn(
  envId: string,
  viewerWasLive: boolean,
  onRevive: () => void
): () => void {
  let waiting = !viewerWasLive
  const revive = () => {
    if (waiting) {
      waiting = false
      stop()
      onRevive()
    }
  }
  const listener = (v: unknown) => void (v === null ? (waiting = true) : revive())
  const listeners = viewerListenersByEnv.get(envId) ?? new Set()
  viewerListenersByEnv.set(envId, listeners.add(listener))
  stopViewerBridge ??=
    window.api?.runtimeEnvironments?.onBrowserClientHostViewerChanged?.((e) => {
      const targets = viewerListenersByEnv.get(e.environmentId)
      Array.from(targets ?? []).forEach((cb) => targets?.has(cb) && cb(e.viewer))
    }) ?? null
  const stop = () => {
    waiting = false
    listeners.delete(listener)
    if (listeners.size === 0 && viewerListenersByEnv.get(envId) === listeners) {
      viewerListenersByEnv.delete(envId)
    }
    if (viewerListenersByEnv.size === 0) {
      stopViewerBridge?.()
      stopViewerBridge = null
    }
  }
  if (!viewerWasLive) {
    void readHostViewer(envId).then((v) => v !== null && revive())
  }
  return stop
}

/** A pane's attach failures, and the This-device page Memory Saver freed that comes back on view. */
export function useClientHostedPageAttachment(
  browserPageId: string,
  onUpdatePageState: ClientHostedBrowserPagePaneProps['onUpdatePageState'],
  loadFailureRef: RefObject<BrowserGuestMetadata['loadError']>,
  context: { runtimeEnvironmentId: string; worktreeId: string; mayHostHere: boolean }
) {
  const { runtimeEnvironmentId, worktreeId, mayHostHere } = context
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [guestMissing, setGuestMissing] = useState(false)
  // Bumped when a freed page is mounted again, so the pane attaches once more.
  const [remountRevision, setRemountRevision] = useState(0)
  const retryGuestRecoveryRef = useRef<() => void>(() => {})
  const stopWakeRef = useRef<() => void>(() => {})
  const stopViewerWatchRef = useRef<() => void>(() => {})
  const retryRef = useRef<RetryState>('idle')
  // Retained across provisional mounts until a settled navigation, explicit Reload, or new generation.
  const attemptedRecoveryKeyRef = useRef<string | null>(null)
  const pendingOutcomeKeyRef = useRef<string | null>(null)
  const updatePageStateRef = useRef(onUpdatePageState)
  useLayoutEffect(() => {
    updatePageStateRef.current = onUpdatePageState
    retryGuestRecoveryRef.current = () => {
      onUpdatePageState(browserPageId, { loading: false })
      setAttachmentError('browser_client_page_guest_unavailable')
    }
  }, [browserPageId, onUpdatePageState])
  useEffect(() => () => stopWakeRef.current(), [])
  useEffect(() => () => stopViewerWatchRef.current(), [mayHostHere, runtimeEnvironmentId])
  // The pane's successful attach ends any wait a lost guest left, so it can't report a stale failure.
  const setPaneAttachmentError = useCallback((error: string | null): void => {
    if (error === null) {
      stopWakeRef.current()
      stopViewerWatchRef.current()
      retryRef.current = 'idle'
      setGuestMissing(false)
    }
    setAttachmentError(error)
  }, [])
  /** Releases the recovery budget and records recovery success once a real document settles. */
  const noteSettledNavigation = useCallback((): void => {
    attemptedRecoveryKeyRef.current = null
    if (pendingOutcomeKeyRef.current !== null) {
      pendingOutcomeKeyRef.current = null
      observeRemoteOutcome('client_hosted_page_recover_ok')
    }
  }, [])

  /** A missing page may be one Memory Saver freed: once the pane shows, main remakes it. */
  const wakeWhenShown = useCallback(
    (
      container: HTMLElement,
      pageHostGeneration: number,
      code: string,
      onUnavailable?: () => void,
      options?: { freedOnly?: boolean }
    ): (() => void) => {
      stopWakeRef.current()
      stopViewerWatchRef.current()
      const ownsRetry = retryRef.current === 'pending'
      const settleRetry = (): void => {
        if (ownsRetry && retryRef.current === 'waking') {
          retryRef.current = 'idle'
        }
      }
      if (code !== UNAVAILABLE_CODE) {
        if (ownsRetry) {
          retryRef.current = 'idle'
          updatePageStateRef.current(browserPageId, { loading: false })
        }
        setGuestMissing(false)
        setAttachmentError(code)
        return () => {}
      }
      if (ownsRetry) {
        retryRef.current = 'waking'
      }
      setGuestMissing(true)
      const page = { browserPageId, pageHostGeneration }
      const recoveryKey = `${browserPageId}:${pageHostGeneration}`
      let active = true
      let stopWake = (): void => {}
      let stopShown = (): void => {}
      let stopContact = (): void => {}
      const isShown = () => container.isConnected && isBrowserClientPageContainerShown(container)
      const isInContact = () => Boolean(readRuntimeHostStatusEntry(runtimeEnvironmentId)?.status)
      const isGenCurrent = () => {
        const p = useAppStore.getState().remoteBrowserPageHandlesByPageId[browserPageId]?.placement
        return !p || (p.kind === 'client' && p.pageHostGeneration === pageHostGeneration)
      }
      const completeMounted = (): void => {
        if (ownsRetry && retryRef.current === 'waking') {
          loadFailureRef.current = null
          updatePageStateRef.current(browserPageId, { loading: true, loadError: null })
        }
        settleRetry()
        setGuestMissing(false)
        setRemountRevision((revision) => revision + 1)
      }
      const failUnavailable = (viewerWasLive: boolean): void => {
        if (ownsRetry && retryRef.current === 'waking') {
          updatePageStateRef.current(browserPageId, { loading: false })
        }
        settleRetry()
        setGuestMissing(false)
        if (onUnavailable) {
          return onUnavailable()
        }
        setAttachmentError(code)
        stopViewerWatchRef.current()
        if (mayHostHere) {
          stopViewerWatchRef.current = watchViewerReturn(
            runtimeEnvironmentId,
            viewerWasLive,
            () => {
              attemptedRecoveryKeyRef.current = null
              setRemountRevision((revision) => revision + 1)
            }
          )
        }
      }
      const fence = (resume: () => void, requireContact = true): boolean => {
        if (!active || !isGenCurrent()) {
          return false
        }
        if (!isShown()) {
          stopWake()
          stopShown()
          stopShown = whenBrowserClientPageContainerShown(container, resume)
          return false
        }
        if (requireContact && !isInContact()) {
          stopWake()
          stopContact()
          stopContact = appRuntimeStatusSubscriptions().subscribeEntry(runtimeEnvironmentId, () => {
            if (active && isInContact()) {
              stopContact()
              stopContact = () => {}
              resume()
            }
          })
          return false
        }
        return true
      }
      const runRecovery = async (): Promise<void> => {
        const resume = () => void runRecovery()
        const ready = (): boolean => {
          if (!fence(resume)) {
            return false
          }
          if (!hasAttachedBrowserClientPage(page)) {
            return true
          }
          pendingOutcomeKeyRef.current = recoveryKey
          completeMounted()
          return false
        }
        let viewer = ready() ? await readHostViewer(runtimeEnvironmentId) : undefined
        if (viewer === null && ready()) {
          await ensureBrowserClientHostOnRuntimeContact(
            useAppStore.getState(),
            runtimeEnvironmentId
          ).catch(() => {})
          viewer = ready() ? await readHostViewer(runtimeEnvironmentId) : undefined
        }
        if (viewer === undefined || !ready()) {
          return
        }
        if (viewer === null) {
          observeRemoteOutcome('client_hosted_page_recover_host_unavailable')
          return failUnavailable(false)
        }
        await refreshWebRuntimeSessionTabsSnapshot(runtimeEnvironmentId, worktreeId, {
          acceptCurrentSnapshot: true,
          background: true
        }).catch(() => {})
        if (!ready()) {
          return
        }
        let settled = false
        stopWake = wakeBrowserClientPage(
          page,
          () => {
            if (settled ? active && isGenCurrent() && isShown() : fence(resume)) {
              if (!settled) {
                settled = true
                pendingOutcomeKeyRef.current = recoveryKey
              }
              completeMounted()
            }
          },
          () => {
            if (!settled && fence(resume)) {
              settled = true
              observeRemoteOutcome('client_hosted_page_recover_wake_failed')
              failUnavailable(true)
            }
          }
        )
      }
      const startWake = (): void => {
        if (!active) {
          return
        }
        stopWake = wakeBrowserClientPage(
          page,
          () => fence(startWake, false) && completeMounted(),
          () => {
            if (!fence(startWake, false)) {
              return
            }
            const freedOnly = options?.freedOnly === true
            if (!mayHostHere || freedOnly || attemptedRecoveryKeyRef.current === recoveryKey) {
              if (freedOnly && !fence(startWake)) {
                return
              }
              if (freedOnly && pendingOutcomeKeyRef.current === recoveryKey) {
                pendingOutcomeKeyRef.current = null
                observeRemoteOutcome('client_hosted_page_recover_wake_failed')
              }
              return failUnavailable(false)
            }
            if (!isInContact()) {
              return readRuntimeHostStatusEntry(runtimeEnvironmentId) !== undefined
                ? failUnavailable(false)
                : void fence(startWake)
            }
            // Release the first wake's mount listener before recovery takes over ownership.
            stopWake()
            attemptedRecoveryKeyRef.current = recoveryKey
            void runRecovery()
          },
          options
        )
      }
      // The shown check can call back synchronously, so the wake's handle exists before it runs.
      stopShown = whenBrowserClientPageContainerShown(container, startWake)
      stopWakeRef.current = () => {
        active = false
        stopShown()
        stopContact()
        stopWake()
        if (ownsRetry && retryRef.current === 'waking') {
          // A pane or generation change cancelled this Reload; nothing is left loading for it.
          updatePageStateRef.current(browserPageId, { loading: false })
        }
        settleRetry()
      }
      return stopWakeRef.current
    },
    [browserPageId, loadFailureRef, mayHostHere, runtimeEnvironmentId, worktreeId]
  )
  // A guest Memory Saver freed is not a failure: it comes back when the pane is next shown.
  const recoverLostGuest = useCallback(
    (container: HTMLElement, pageHostGeneration: number): void => {
      const freed = isBrowserClientPageFreed(browserPageId)
      const unmarked = !freed && !isBrowserClientPageDiscardPending(browserPageId)
      if (unmarked) {
        const key = `${browserPageId}:${pageHostGeneration}`
        if (!mayHostHere || attemptedRecoveryKeyRef.current === key) {
          if (pendingOutcomeKeyRef.current === key) {
            pendingOutcomeKeyRef.current = null
            observeRemoteOutcome('client_hosted_page_recover_wake_failed')
          }
          retryGuestRecoveryRef.current()
          return
        }
        // Charge the unmarked-loss budget before issuing any freedOnly wake IPC.
        attemptedRecoveryKeyRef.current = key
        pendingOutcomeKeyRef.current = key
      }
      wakeWhenShown(
        container,
        pageHostGeneration,
        UNAVAILABLE_CODE,
        freed ? undefined : () => retryGuestRecoveryRef.current(),
        unmarked ? { freedOnly: true } : undefined
      )
    },
    [browserPageId, mayHostHere, wakeWhenShown]
  )
  // Why: main re-parks a page whose reopen failed without telling us; attaching again wakes it.
  const retryAttachment = useCallback(
    (intent: ClientHostedMissingGuestIntent): void => {
      if (intent === 'stop') {
        consumeBrowserPageDeferredNavigation(browserPageId)
        stopWakeRef.current()
        stopViewerWatchRef.current()
        setGuestMissing(true)
        return updatePageStateRef.current(browserPageId, { loading: false })
      }
      if (retryRef.current !== 'idle') {
        return
      }
      attemptedRecoveryKeyRef.current = pendingOutcomeKeyRef.current = null
      retryRef.current = 'pending'
      setGuestMissing(true)
      updatePageStateRef.current(browserPageId, { loading: true })
      setRemountRevision((revision) => revision + 1)
    },
    [browserPageId]
  )
  return {
    attachmentError,
    setAttachmentError: setPaneAttachmentError,
    noteSettledNavigation,
    remountRevision,
    /** How Reload recovers this pane's guest; it attaches again only while the pane shows none. */
    reloadRecovery: {
      retryGuestRecoveryRef,
      onGuestMissing: attachmentError || guestMissing ? retryAttachment : undefined
    },
    wakeWhenShown,
    recoverLostGuest
  }
}
