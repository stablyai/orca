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
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store/index'
import type { BrowserGuestMetadata } from '#shared/browser/guest-lifecycle/browser-guest-metadata'
import type { ClientHostedBrowserPagePaneProps } from '../../describe-page/browser-page-types'

/** What the Reload control asked for while the pane has no guest. */
export type ClientHostedMissingGuestIntent = 'stop' | 'reload'

// A Reload retry is pending until the pane's next wake claims it, then owned by that wake until it settles.
type RetryState = 'idle' | 'pending' | 'waking'

type ClientHostedAttachmentRecoveryOutcome =
  | 'mounted'
  | 'aborted'
  | 'host_unavailable'
  | 'wake_failed'

type ClientHostedAttachmentRecoveryDeps = {
  hasAttachedPage: (page: { browserPageId: string; pageHostGeneration: number }) => boolean
  readViewer: (environmentId: string) => Promise<unknown>
  isInContact: (environmentId: string) => boolean
  isContainerShown: () => boolean
  isGenerationCurrent: () => boolean
  ensureHostOnContact: (environmentId: string) => Promise<void>
  refreshSessionTabs: (environmentId: string, worktreeId: string) => Promise<void>
  wakePage: (
    page: { browserPageId: string; pageHostGeneration: number },
    onMounted: () => void,
    onUnavailable: () => void,
    options?: { freedOnly?: boolean }
  ) => () => void
  observeOutcome: (
    key:
      | 'client_hosted_page_recover_ok'
      | 'client_hosted_page_recover_host_unavailable'
      | 'client_hosted_page_recover_wake_failed'
  ) => void
}

/** One bounded event-driven recovery pass before latching an unavailable notice on a desktop-owned page. */
export async function runClientHostedPageAttachmentRecovery({
  browserPageId,
  pageHostGeneration,
  runtimeEnvironmentId,
  worktreeId,
  mayHostHere,
  freedOnly,
  signal,
  deps
}: {
  browserPageId: string
  pageHostGeneration: number
  runtimeEnvironmentId: string
  worktreeId: string
  mayHostHere: boolean
  freedOnly?: boolean
  signal: AbortSignal
  deps: ClientHostedAttachmentRecoveryDeps
}): Promise<ClientHostedAttachmentRecoveryOutcome> {
  const page = { browserPageId, pageHostGeneration }
  const isAborted = (): boolean =>
    signal.aborted || !deps.isContainerShown() || !deps.isGenerationCurrent()
  const check = (): ClientHostedAttachmentRecoveryOutcome | null => {
    if (isAborted()) {
      return 'aborted'
    }
    if (deps.hasAttachedPage(page)) {
      deps.observeOutcome('client_hosted_page_recover_ok')
      return 'mounted'
    }
    return deps.isInContact(runtimeEnvironmentId) ? null : 'host_unavailable'
  }
  if (!mayHostHere || isAborted()) {
    return 'aborted'
  }
  if (!deps.isInContact(runtimeEnvironmentId)) {
    return 'host_unavailable'
  }
  const readViewer = async (): Promise<unknown> => {
    try {
      return await deps.readViewer(runtimeEnvironmentId)
    } catch {
      return null
    }
  }
  let viewer = await readViewer()
  const afterFirstRead = check()
  if (afterFirstRead) {
    return afterFirstRead
  }
  if (viewer === null) {
    try {
      await deps.ensureHostOnContact(runtimeEnvironmentId)
    } catch {}
    const afterPrepare = check()
    if (afterPrepare) {
      return afterPrepare
    }
    viewer = await readViewer()
    const afterSecondRead = check()
    if (afterSecondRead) {
      return afterSecondRead
    }
    if (viewer === null) {
      deps.observeOutcome('client_hosted_page_recover_host_unavailable')
      return 'host_unavailable'
    }
  }
  try {
    await deps.refreshSessionTabs(runtimeEnvironmentId, worktreeId)
  } catch {}
  const afterRefresh = check()
  if (afterRefresh) {
    return afterRefresh
  }
  return await new Promise<ClientHostedAttachmentRecoveryOutcome>((resolve) => {
    let settled = false
    let stopWake = (): void => {}
    const finish = (outcome: ClientHostedAttachmentRecoveryOutcome): void => {
      if (settled) {
        return
      }
      settled = true
      signal.removeEventListener('abort', onAbort)
      stopWake()
      resolve(outcome)
    }
    const onAbort = (): void => finish('aborted')
    signal.addEventListener('abort', onAbort, { once: true })
    stopWake = deps.wakePage(
      page,
      () => {
        deps.observeOutcome('client_hosted_page_recover_ok')
        finish('mounted')
      },
      () => {
        deps.observeOutcome('client_hosted_page_recover_wake_failed')
        finish('wake_failed')
      },
      freedOnly ? { freedOnly: true } : undefined
    )
    if (signal.aborted) {
      onAbort()
    }
  })
}

/** A pane's attach failures, and the This-device page Memory Saver freed that comes back on view. */
export function useClientHostedPageAttachment(
  browserPageId: string,
  onUpdatePageState: ClientHostedBrowserPagePaneProps['onUpdatePageState'],
  loadFailureRef: RefObject<BrowserGuestMetadata['loadError']>,
  context: {
    runtimeEnvironmentId: string
    worktreeId: string
    mayHostHere: boolean
  }
) {
  const { runtimeEnvironmentId, worktreeId, mayHostHere } = context
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [recovering, setRecovering] = useState(false)
  // Bumped when a freed page is mounted again, so the pane attaches once more.
  const [remountRevision, setRemountRevision] = useState(0)
  const retryGuestRecoveryRef = useRef<() => void>(() => {})
  const stopWakeRef = useRef<() => void>(() => {})
  const retryRef = useRef<RetryState>('idle')
  const attemptedRecoveryKeyRef = useRef<string | null>(null)
  const recoveringRef = useRef(false)
  const updatePageStateRef = useRef(onUpdatePageState)
  useLayoutEffect(() => {
    updatePageStateRef.current = onUpdatePageState
    retryGuestRecoveryRef.current = () => {
      onUpdatePageState(browserPageId, { loading: false })
      setAttachmentError('browser_client_page_guest_unavailable')
    }
  }, [browserPageId, onUpdatePageState])
  useEffect(() => () => stopWakeRef.current(), [])
  // Revive once when the client host viewer returns after an unavailable notice latched.
  useEffect(() => {
    if (
      attachmentError !== 'browser_client_page_renderer_visible_page_unavailable' ||
      !mayHostHere
    ) {
      return
    }
    let triggered = false
    return window.api?.runtimeEnvironments?.onBrowserClientHostViewerChanged?.((event) => {
      if (triggered || event.environmentId !== runtimeEnvironmentId || event.viewer === null) {
        return
      }
      triggered = true
      attemptedRecoveryKeyRef.current = null
      setRemountRevision((revision) => revision + 1)
    })
  }, [attachmentError, mayHostHere, runtimeEnvironmentId])
  // The pane's successful attach ends any wait a lost guest left, so it can't report a stale failure.
  const setPaneAttachmentError = useCallback((error: string | null): void => {
    if (error === null) {
      stopWakeRef.current()
      retryRef.current = 'idle'
      attemptedRecoveryKeyRef.current = null
    }
    setAttachmentError(error)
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
      const ownsRetry = retryRef.current === 'pending'
      const settleRetry = (): void => {
        if (ownsRetry && retryRef.current === 'waking') {
          retryRef.current = 'idle'
        }
      }
      if (code !== 'browser_client_page_renderer_visible_page_unavailable') {
        if (ownsRetry) {
          retryRef.current = 'idle'
          updatePageStateRef.current(browserPageId, { loading: false })
        }
        setAttachmentError(code)
        return () => {}
      }
      if (ownsRetry) {
        retryRef.current = 'waking'
      }
      const failUnavailable = (): void => {
        if (ownsRetry && retryRef.current === 'waking') {
          updatePageStateRef.current(browserPageId, { loading: false })
        }
        settleRetry()
        if (onUnavailable) {
          onUnavailable()
        } else {
          setAttachmentError(code)
        }
      }
      const completeMounted = (): void => {
        if (ownsRetry && retryRef.current === 'waking') {
          // Main remade this page and reopens it, so the failure this Reload answered is stale.
          loadFailureRef.current = null
          updatePageStateRef.current(browserPageId, { loading: true, loadError: null })
        }
        settleRetry()
        setRemountRevision((revision) => revision + 1)
      }
      let active = true
      let stopWake = (): void => {}
      let stopShown = (): void => {}
      let recoveryController: AbortController | null = null
      const setRecoveringState = (next: boolean): void => {
        if (recoveringRef.current !== next) {
          recoveringRef.current = next
          setRecovering(next)
        }
      }
      const startWake = (): void => {
        if (!active) {
          return
        }
        stopWake = wakeBrowserClientPage(
          { browserPageId, pageHostGeneration },
          completeMounted,
          () => {
            if (!active) {
              return
            }
            const recoveryKey = `${browserPageId}:${pageHostGeneration}`
            if (!mayHostHere || attemptedRecoveryKeyRef.current === recoveryKey) {
              failUnavailable()
              return
            }
            attemptedRecoveryKeyRef.current = recoveryKey
            const controller = new AbortController()
            recoveryController = controller
            setRecoveringState(true)
            void runClientHostedPageAttachmentRecovery({
              browserPageId,
              pageHostGeneration,
              runtimeEnvironmentId,
              worktreeId,
              mayHostHere,
              freedOnly: options?.freedOnly,
              signal: controller.signal,
              deps: {
                hasAttachedPage: hasAttachedBrowserClientPage,
                readViewer: (envId) =>
                  window.api?.runtimeEnvironments?.browserClientHostViewer?.(envId) ??
                  Promise.resolve(null),
                isInContact: (envId) => Boolean(readRuntimeHostStatusEntry(envId)?.status),
                isContainerShown: () =>
                  container.isConnected && isBrowserClientPageContainerShown(container),
                isGenerationCurrent: () => {
                  const placement =
                    useAppStore.getState().remoteBrowserPageHandlesByPageId[browserPageId]
                      ?.placement
                  return (
                    !placement ||
                    (placement.kind === 'client' &&
                      placement.pageHostGeneration === pageHostGeneration)
                  )
                },
                ensureHostOnContact: (envId) =>
                  ensureBrowserClientHostOnRuntimeContact(useAppStore.getState(), envId),
                refreshSessionTabs: (envId, wtId) =>
                  refreshWebRuntimeSessionTabsSnapshot(envId, wtId, {
                    acceptCurrentSnapshot: true,
                    background: true
                  }),
                wakePage: wakeBrowserClientPage,
                observeOutcome: observeRemoteOutcome
              }
            }).then((outcome) => {
              if (recoveryController === controller) {
                recoveryController = null
                setRecoveringState(false)
              }
              if (!active || controller.signal.aborted) {
                return
              }
              if (outcome === 'mounted') {
                completeMounted()
                return
              }
              if (outcome === 'aborted') {
                // Re-arm on view if the tab was hidden mid-recovery so showing it again can recover.
                if (container.isConnected && !isBrowserClientPageContainerShown(container)) {
                  if (attemptedRecoveryKeyRef.current === recoveryKey) {
                    attemptedRecoveryKeyRef.current = null
                  }
                  stopShown = whenBrowserClientPageContainerShown(container, startWake)
                }
                return
              }
              failUnavailable()
            })
          },
          options
        )
      }
      // The shown check can call back synchronously, so the wake's handle exists before it runs.
      stopShown = whenBrowserClientPageContainerShown(container, startWake)
      stopWakeRef.current = () => {
        active = false
        stopShown()
        stopWake()
        recoveryController?.abort()
        recoveryController = null
        setRecoveringState(false)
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
      const discardPending = isBrowserClientPageDiscardPending(browserPageId)
      if (!freed && !discardPending) {
        if (!mayHostHere) {
          retryGuestRecoveryRef.current()
          return
        }
        wakeWhenShown(
          container,
          pageHostGeneration,
          'browser_client_page_renderer_visible_page_unavailable',
          () => retryGuestRecoveryRef.current(),
          { freedOnly: true }
        )
        return
      }
      wakeWhenShown(
        container,
        pageHostGeneration,
        'browser_client_page_renderer_visible_page_unavailable',
        freed ? undefined : () => retryGuestRecoveryRef.current()
      )
    },
    [browserPageId, mayHostHere, wakeWhenShown]
  )
  // Why: main re-parks a page whose reopen failed without telling us; attaching again wakes it.
  const retryAttachment = useCallback(
    (intent: ClientHostedMissingGuestIntent): void => {
      if (intent === 'stop') {
        // Stop always drops a typed URL waiting for a guest, and cancels any in-flight recovery pass.
        consumeBrowserPageDeferredNavigation(browserPageId)
        if (recoveringRef.current) {
          stopWakeRef.current()
          updatePageStateRef.current(browserPageId, { loading: false })
          return
        }
        if (retryRef.current === 'idle') {
          updatePageStateRef.current(browserPageId, { loading: false })
        }
        return
      }
      if (retryRef.current !== 'idle') {
        // One retry owns the wake; a repeat Reload joins it.
        return
      }
      attemptedRecoveryKeyRef.current = null
      retryRef.current = 'pending'
      updatePageStateRef.current(browserPageId, { loading: true })
      setRemountRevision((revision) => revision + 1)
    },
    [browserPageId]
  )
  return {
    attachmentError,
    setAttachmentError: setPaneAttachmentError,
    remountRevision,
    /** How Reload recovers this pane's guest; it attaches again only while the pane shows none. */
    reloadRecovery: {
      retryGuestRecoveryRef,
      onGuestMissing: attachmentError || recovering ? retryAttachment : undefined
    },
    wakeWhenShown,
    recoverLostGuest
  }
}
