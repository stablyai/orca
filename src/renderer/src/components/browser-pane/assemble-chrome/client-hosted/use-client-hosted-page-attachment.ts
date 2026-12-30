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

const noop = (): void => {}
const READ_ERR = Symbol('viewer-read-error')
const BG_REFRESH = { acceptCurrentSnapshot: true, background: true } as const
const viewerListenersByEnv = new Map<string, Set<(viewer: unknown) => void>>()
let stopViewerBridge: (() => void) | null = null

const isInContact = (envId: string) => Boolean(readRuntimeHostStatusEntry(envId)?.status)
const isGenCurrent = (pageId: string, gen: number): boolean => {
  const p = useAppStore.getState().remoteBrowserPageHandlesByPageId[pageId]?.placement
  return !p || (p.kind === 'client' && p.pageHostGeneration === gen)
}
async function readOrReclaimViewer(envId: string, ready: () => boolean): Promise<unknown> {
  const read = () => (ready() ? readHostViewer(envId) : Promise.resolve(undefined))
  const v = await read()
  if (v !== null || !ready()) {
    return v
  }
  await ensureBrowserClientHostOnRuntimeContact(useAppStore.getState(), envId).catch(noop)
  return read()
}
const readHostViewer = (envId: string) =>
  (
    window.api?.runtimeEnvironments?.browserClientHostViewer?.(envId) ?? Promise.resolve(null)
  ).catch(() => READ_ERR)
const watchContact = (envId: string, onContact: () => void): (() => void) => {
  let on = true
  const off = appRuntimeStatusSubscriptions().subscribeEntry(
    envId,
    () => void (on && isInContact(envId) && ((on = false), off(), onContact()))
  )
  return () => void ((on = false), off())
}

/** One shared preload viewer subscription routed by environmentId; tracks loss/successor transitions. */
function watchViewerReturn(envId: string, initial: unknown, observedAbsent: boolean) {
  let sawAbsent = observedAbsent || initial === null
  let returned = false
  let armed: (() => void) | null = null
  const set = viewerListenersByEnv.get(envId) ?? new Set()
  const stop = (): void => {
    armed = null
    if (!set.delete(onViewer)) {
      return
    }
    void (set.size === 0 && viewerListenersByEnv.delete(envId))
    void (viewerListenersByEnv.size === 0 && (stopViewerBridge?.(), (stopViewerBridge = null)))
  }
  const fire = () => void (armed && ((cb) => (stop(), cb()))(armed))
  const onViewer = (v: unknown) =>
    void (v === null
      ? ((sawAbsent = true), (returned = false))
      : (sawAbsent || (initial !== undefined && v !== initial)) && ((returned = true), fire()))
  viewerListenersByEnv.set(envId, set.add(onViewer))
  stopViewerBridge ??=
    window.api?.runtimeEnvironments?.onBrowserClientHostViewerChanged?.((e) => {
      const targets = viewerListenersByEnv.get(e.environmentId)
      Array.from(targets ?? []).forEach((cb) => targets?.has(cb) && cb(e.viewer))
    }) ?? null
  return {
    stop,
    arm: (onRevive: () => void, catchUp = false): (() => void) => {
      armed = set.has(onViewer) ? onRevive : null
      if (!armed || returned) {
        return (fire(), noop)
      }
      if (sawAbsent && catchUp) {
        void readHostViewer(envId).then((v) => v != null && v !== READ_ERR && fire())
      }
      return stop
    }
  }
}

/** A pane's attach failures, and the This-device page Memory Saver freed that comes back on view. */
export function useClientHostedPageAttachment(
  browserPageId: string,
  onUpdatePageState: ClientHostedBrowserPagePaneProps['onUpdatePageState'],
  loadFailureRef: RefObject<BrowserGuestMetadata['loadError']>,
  context: { runtimeEnvironmentId: string; worktreeId: string; mayHostHere: boolean }
) {
  const { runtimeEnvironmentId: envId, worktreeId, mayHostHere } = context
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [guestMissing, setGuestMissing] = useState(false)
  // Bumped when a freed page is mounted again, so the pane attaches once more.
  const [remountRevision, setRemountRevision] = useState(0)
  const retryGuestRecoveryRef = useRef<() => void>(() => {})
  const stopWakeRef = useRef<() => void>(() => {})
  const stopWatchRef = useRef<() => void>(noop)
  const retryRef = useRef<RetryState>('idle')
  // Retained across provisional mounts until a settled navigation, explicit Reload, or new generation.
  const attemptedKeyRef = useRef<string | null>(null)
  const pendingKeyRef = useRef<string | null>(null)
  const updatePageStateRef = useRef(onUpdatePageState)
  const bump = () => setRemountRevision((revision) => revision + 1)
  const clearWatch = () => void (stopWatchRef.current(), (stopWatchRef.current = noop))
  const failOutcome = (key: string) =>
    void (
      pendingKeyRef.current === key &&
      ((pendingKeyRef.current = null),
      observeRemoteOutcome('client_hosted_page_recover_wake_failed'))
    )
  useLayoutEffect(() => {
    updatePageStateRef.current = onUpdatePageState
    retryGuestRecoveryRef.current = () => {
      onUpdatePageState(browserPageId, { loading: false })
      setAttachmentError('browser_client_page_guest_unavailable')
    }
  }, [browserPageId, onUpdatePageState])
  useEffect(
    () => () => void (stopWakeRef.current(), (pendingKeyRef.current = null)),
    [browserPageId]
  )
  useEffect(() => clearWatch, [mayHostHere, envId])
  // The pane's successful attach ends any wait a lost guest left, so it can't report a stale failure.
  const setPaneAttachmentError = useCallback((error: string | null): void => {
    if (error === null) {
      stopWakeRef.current()
      clearWatch()
      retryRef.current = 'idle'
      setGuestMissing(false)
    }
    setAttachmentError(error)
  }, [])
  /** Releases the recovery budget and records recovery success only for the matching generation. */
  const noteSettledNavigation = useCallback(
    (gen: number): void => {
      const hit = pendingKeyRef.current === `${browserPageId}:${gen}`
      attemptedKeyRef.current = pendingKeyRef.current = null
      void (hit && observeRemoteOutcome('client_hosted_page_recover_ok'))
    },
    [browserPageId]
  )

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
      clearWatch()
      const ownsRetry = retryRef.current === 'pending'
      const endRetry = (
        updates?: Parameters<typeof onUpdatePageState>[1],
        clearErr = false
      ): void => {
        if (ownsRetry && retryRef.current === 'waking') {
          retryRef.current = 'idle'
          void (clearErr && (loadFailureRef.current = null))
          void (updates && updatePageStateRef.current(browserPageId, updates))
        }
      }
      if (code !== 'browser_client_page_renderer_visible_page_unavailable') {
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
      const key = `${browserPageId}:${pageHostGeneration}`
      const freedOnly = options?.freedOnly === true
      void (freedOnly && (pendingKeyRef.current = key))
      const s = { active: true, done: false, wake: noop, shown: noop, contact: noop, gap: noop }
      const stopWait = () => void (s.shown(), s.contact(), (s.shown = s.contact = noop))
      const stopAll = () =>
        void ((s.active = false), stopWait(), s.gap(), s.wake(), (s.gap = s.wake = noop))
      const mount = (): void => {
        s.done = true
        endRetry({ loading: true, loadError: null }, true)
        setGuestMissing(false)
        clearWatch()
        stopAll()
        bump()
      }
      const revive = (): void =>
        void (
          clearWatch(),
          fence(revive)
            ? (stopAll(), (attemptedKeyRef.current = null), bump())
            : s.active && (stopWatchRef.current = stopWait)
        )
      const fail = (watch?: ReturnType<typeof watchViewerReturn>, catchUp = false): void => {
        void ((s.done = true), (s.gap = noop), endRetry({ loading: false }), setGuestMissing(false))
        if (onUnavailable) {
          return (watch?.stop(), onUnavailable())
        }
        setAttachmentError(code)
        clearWatch()
        const stop = !mayHostHere
          ? (watch?.stop(), noop)
          : isInContact(envId)
            ? (watch?.arm(revive, catchUp) ?? noop)
            : (watch?.stop(), watchContact(envId, revive))
        void (stop !== noop && (stopWatchRef.current = stop))
      }
      const fence = (resume: () => void, reqContact = true): boolean =>
        !s.active || !container.isConnected || !isGenCurrent(browserPageId, pageHostGeneration)
          ? (stopAll(), false)
          : !isBrowserClientPageContainerShown(container)
            ? (s.wake(),
              stopWait(),
              (s.shown = whenBrowserClientPageContainerShown(container, resume)),
              false)
            : reqContact && !isInContact(envId)
              ? (s.wake(),
                stopWait(),
                (s.contact = watchContact(
                  envId,
                  () => void ((s.contact = noop), s.active && resume())
                )),
                false)
              : true
      const mountGuarded = (reqContact: boolean): void => {
        const resume = () =>
          void (fence(resume, reqContact) && hasAttachedBrowserClientPage(page) && mount())
        void (fence(resume, reqContact) && mount())
      }
      const runRecovery = async (): Promise<void> => {
        s.gap()
        const resume = () => void runRecovery()
        const ready = (): boolean =>
          !fence(resume)
            ? false
            : hasAttachedBrowserClientPage(page)
              ? ((pendingKeyRef.current = key), mount(), false)
              : true
        const viewer = await readOrReclaimViewer(envId, ready)
        if (viewer === undefined || !ready()) {
          return
        }
        if (viewer === null || viewer === READ_ERR) {
          const absent = viewer === null
          observeRemoteOutcome('client_hosted_page_recover_host_unavailable')
          return fail(watchViewerReturn(envId, absent ? null : undefined, absent), absent)
        }
        const gap = watchViewerReturn(envId, viewer, false)
        s.gap = gap.stop
        await refreshWebRuntimeSessionTabsSnapshot(envId, worktreeId, BG_REFRESH).catch(noop)
        if (!ready()) {
          return s.gap()
        }
        let settled = false
        s.wake = wakeBrowserClientPage(
          page,
          () =>
            settled
              ? mountGuarded(true)
              : void (
                  s.gap(),
                  fence(resume) && ((settled = true), (pendingKeyRef.current = key), mount())
                ),
          () =>
            void (
              !settled &&
              (fence(resume)
                ? ((settled = true),
                  observeRemoteOutcome('client_hosted_page_recover_wake_failed'),
                  fail(gap))
                : s.gap())
            )
        )
      }
      const finishFreed = (): void =>
        void (
          fence(finishFreed, true) &&
          (hasAttachedBrowserClientPage(page) ? mount() : (failOutcome(key), fail()))
        )
      const startWake = (): void => {
        if (!s.active) {
          return
        }
        let settled = false
        const onMissed = (): void => {
          if (freedOnly) {
            return ((settled = true), finishFreed())
          }
          if (!fence(startWake, false)) {
            return
          }
          if (!mayHostHere || attemptedKeyRef.current === key) {
            settled = true
            return fail(
              mayHostHere && isInContact(envId)
                ? watchViewerReturn(envId, undefined, false)
                : undefined
            )
          }
          if (!isInContact(envId)) {
            return readRuntimeHostStatusEntry(envId) !== undefined
              ? ((settled = true), fail())
              : void fence(startWake)
          }
          // Release the first wake's mount listener before recovery takes over ownership.
          s.wake()
          attemptedKeyRef.current = key
          void runRecovery()
        }
        s.wake = wakeBrowserClientPage(
          page,
          () =>
            freedOnly
              ? void (fence(finishFreed, true) && mount())
              : settled
                ? mountGuarded(mayHostHere)
                : void (fence(startWake, false) && mount()),
          onMissed,
          options
        )
      }
      // The shown check can call back synchronously, so the wake's handle exists before it runs.
      s.shown = whenBrowserClientPageContainerShown(container, startWake)
      stopWakeRef.current = () => {
        stopAll()
        void (
          !s.done &&
          ((s.done = true), pendingKeyRef.current === key && (pendingKeyRef.current = null))
        )
        endRetry({ loading: false })
      }
      return stopWakeRef.current
    },
    [browserPageId, envId, loadFailureRef, mayHostHere, worktreeId]
  )
  // A guest Memory Saver freed is not a failure: it comes back when the pane is next shown.
  const recoverLostGuest = useCallback(
    (container: HTMLElement, pageHostGeneration: number): void => {
      const freed = isBrowserClientPageFreed(browserPageId)
      const unmarked = !freed && !isBrowserClientPageDiscardPending(browserPageId)
      if (unmarked) {
        const key = `${browserPageId}:${pageHostGeneration}`
        if (!mayHostHere || attemptedKeyRef.current === key) {
          return (failOutcome(key), retryGuestRecoveryRef.current())
        }
        // Charge the unmarked-loss budget before issuing any freedOnly wake IPC.
        attemptedKeyRef.current = pendingKeyRef.current = key
      }
      wakeWhenShown(
        container,
        pageHostGeneration,
        'browser_client_page_renderer_visible_page_unavailable',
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
        pendingKeyRef.current = null
        stopWakeRef.current()
        clearWatch()
        setGuestMissing(true)
        return updatePageStateRef.current(browserPageId, { loading: false })
      }
      if (retryRef.current !== 'idle') {
        return
      }
      attemptedKeyRef.current = pendingKeyRef.current = null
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
