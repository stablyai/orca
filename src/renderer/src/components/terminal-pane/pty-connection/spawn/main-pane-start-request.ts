// Ask main to start, wait for its bound terminal, then attach without a window-owned spawn.

import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { RECIPE_VM_OPEN_HOLD_MS } from '../../../../../../shared/remote-runtime/recipe-vm-wake'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import {
  adoptMainBinding,
  clearPaneStartFailure,
  showPaneStartFailure,
  showPaneTerminalEnded,
  waitsForMainPaneStart
} from './main-pane-start-wait'
import { waitForPaneVm } from './pane-vm-wake-wait'
import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'
import { mainStartsPane } from './main-starts-pane'
import { settlePaneStartOwner } from '@/store/terminals/tabs/creation/pane-start-owner'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

type MainPaneStartHandlers = {
  /** Runs once main's start for the pane ends: the pane is bound to its terminal. */
  attach: () => void
  /** Main handed a twin's start back: start it as today. */
  today?: () => void
  /** Main refused the start, or showed it failed. */
  refused?: () => void
  /** Main started nothing: the pane's start ran its course and its terminal ended. */
  exited?: () => void
  /** The start waits for its sleeping recipe VM, or no longer does. */
  vmWait?: (waiting: boolean) => void
}

/** Ask main and attach after its start; false preserves paired-server ownership for the caller. */
export function startPaneThroughMain(
  session: ConnectPanePtySession,
  handlers: MainPaneStartHandlers
): boolean {
  const tabId = parsePaneKey(session.cacheKey)?.tabId
  if (!tabId) {
    return false
  }
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> START THROUGH MAIN`)
  const refused = (code: string): void => {
    showPaneStartFailure(session, code)
    handlers.refused?.()
  }
  // One limit for every wait of this start: the host's own for a workspace open.
  let vmWaitEndsAt: number | undefined
  return sendLayoutApply(
    useAppStore.getState(),
    session.deps.worktreeId,
    { type: 'startPane', tabId, paneKey: session.cacheKey },
    {
      // Main's reply lands after the frame that shows the pane starting, or bound when it was live.
      apply: (result) => {
        if (session.disposed || waitsForMainPaneStart(session, handlers.attach, handlers.refused)) {
          return
        }
        if (result?.exited && handlers.exited) {
          handlers.exited()
          return
        }
        adoptMainBinding(session, useAppStore.getState())
        handlers.attach()
      },
      asToday: handlers.today ?? (() => refused('host_not_owned')),
      refused,
      awaitVm: (environmentId, done) => {
        vmWaitEndsAt ??= Date.now() + RECIPE_VM_OPEN_HOLD_MS
        handlers.vmWait?.(true)
        waitForPaneVm(session, environmentId, vmWaitEndsAt, (up) => {
          handlers.vmWait?.(false)
          done(up)
        })
      }
    }
  )
}

/** Bounded wait for a paired server startPane to deliver a handle before surfacing failure (S3). */
export const ROUTED_START_WAIT_TIMEOUT_MS = 15_000

/** Delegate window-initiated wake/restart/missing-reattach starts to main; today handles panes outside main’s ownership. */
export function startPaneThroughMainThenAttach(
  session: ConnectPanePtySession,
  today: () => Promise<string | null>
): Promise<string | null> {
  if (!mainStartsPane(session)) {
    return today()
  }
  if (session.mainStartAttach) {
    // Do not retry main’s own attach-missing verdict; immediate terminal death would otherwise loop starts.
    showPaneStartFailure(session, 'terminal_not_started')
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    let resolved = false
    let timedOut = false
    let attached = false
    let waitsForVm = false
    let timeout: ReturnType<typeof setTimeout> | null = null
    let stopStartWatch: (() => void) | null = null
    const clearTimer = (): void => {
      if (timeout !== null) {
        clearTimeout(timeout)
        timeout = null
      }
    }
    const finish = (value: string | null | Promise<string | null>): void => {
      if (resolved) {
        return
      }
      resolved = true
      clearTimer()
      stopStartWatch?.()
      stopStartWatch = null
      const idx = session.waitTeardowns.indexOf(teardown)
      if (idx !== -1) {
        session.waitTeardowns.splice(idx, 1)
      }
      resolve(value)
    }
    const teardown = (): void => finish(null)
    session.waitTeardowns.push(teardown)
    const syncTimer = (status: string | undefined): void => {
      if (resolved || session.runtimeEnvironmentId === null) {
        return
      }
      // Do not count the VM's wake, or time the server reports the pane as starting/resuming (R3-1).
      if (waitsForVm || status === 'starting' || status === 'resuming') {
        clearTimer()
        return
      }
      if (timeout === null) {
        timeout = setTimeout(() => {
          timeout = null
          if (!resolved) {
            timedOut = true
            showPaneStartFailure(session, 'terminal_not_started')
            finish(null)
          }
        }, ROUTED_START_WAIT_TIMEOUT_MS)
      }
    }
    const startToday = (): void => {
      settlePaneStartOwner(session.cacheKey, 'window')
      finish(today())
    }
    const sent = startPaneThroughMain(session, {
      attach: () => {
        if (session.disposed || attached) {
          return
        }
        const currentStatus =
          useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status
        if (currentStatus === 'exited') {
          // Main retained this pane in the exited state; its Restart/Close overlay is driven by store state.
          finish(null)
          return
        }
        const ptyId = session.deps.restoredPtyIdByLeafId?.[session.pane.leafId] ?? null
        if (ptyId) {
          // Even after the bounded wait surfaced failure, a late-resolving start still attaches its terminal (R3-1)
          // and clears the timeout failure card (S7).
          attached = true
          if (timedOut) {
            clearPaneStartFailure(session, 'terminal_not_started')
          }
          // Main started a fresh terminal: follow its output, as a window start does.
          session.resetFreshSpawnFollowOutput()
          startDeferredSessionReattach(session, ptyId, { afterMainStart: true })
        } else if (!resolved && session.runtimeEnvironmentId !== null) {
          showPaneStartFailure(session, 'terminal_not_started')
        }
        finish(ptyId)
      },
      today: startToday,
      refused: () => {
        if (timedOut) {
          // The refusal's own message replaces the timeout's.
          clearPaneStartFailure(session, 'terminal_not_started')
        }
        teardown()
      },
      vmWait: (waiting) => {
        waitsForVm = waiting
        syncTimer(useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status)
      },
      // Main never reruns a spent start: the pane shows it exited, and a user Restart starts in the window.
      exited: () => {
        if (session.deps.restartsPane) {
          startToday()
          return
        }
        if (
          useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status !== 'exited'
        ) {
          showPaneTerminalEnded(session)
        }
        teardown()
      }
    })
    if (!sent) {
      finish(today())
      return
    }
    if (!resolved && session.runtimeEnvironmentId !== null) {
      syncTimer(useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status)
      stopStartWatch = subscribeAppStoreKeys(['terminalPaneStartsByPaneKey'], () => {
        syncTimer(useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status)
      })
    }
  })
}

/** Sessions whose sleeping startPane already replied ok without leaving sleeping: never spin. */
const sleepingStartPaneSettled = new WeakSet<ConnectPanePtySession>()

/** Replace window starts with main-owned starts; sleeping panes wait for first view, while held panes attach and honor refusal. */
export function defersToMainPaneStart(
  session: ConnectPanePtySession,
  connect: () => void
): boolean {
  if (waitsForMainPaneStart(session, connect)) {
    return true
  }
  if (!session.deps.restoredPtyIdByLeafId?.[session.pane.leafId]) {
    // Why: a start that ended between mount and this connect bound the pane; attach it, never start another.
    adoptMainBinding(session, useAppStore.getState())
  }
  if (!mainStartsPane(session)) {
    return false
  }
  const paneStatus = useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status
  if (!session.deps.restartsPane && !session.pendingReplacedPtyId && paneStatus === 'exited') {
    // Wait passively while main retains this pane exited; if another window or mobile restarts it, attach once status leaves exited.
    const unsubscribe = subscribeAppStoreKeys(['terminalPaneStartsByPaneKey'], () => {
      if (
        useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status === 'exited'
      ) {
        return
      }
      unsubscribe()
      const idx = session.waitTeardowns.indexOf(unsubscribe)
      if (idx !== -1) {
        session.waitTeardowns.splice(idx, 1)
      }
      if (!session.disposed) {
        connect()
      }
    })
    session.waitTeardowns.push(unsubscribe)
    return true
  }
  if (paneStatus !== 'sleeping') {
    return false
  }
  if (sleepingStartPaneSettled.has(session)) {
    return false
  }
  const startOnView = (): void => {
    session.mainPaneStartOnReveal = null
    const today = (): void => {
      settlePaneStartOwner(session.cacheKey, 'window')
      connect()
    }
    // Why re-armed on a refusal: a failed call is retried by the pane's next view.
    const refused = (): void => {
      session.mainPaneStartOnReveal = startOnView
    }
    const attach = (): void => {
      if (
        useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status === 'sleeping'
      ) {
        // Main replied ok without leaving sleeping: break the startPane loop instead of recursing.
        sleepingStartPaneSettled.add(session)
        if (!session.deps.restoredPtyIdByLeafId?.[session.pane.leafId]) {
          showPaneStartFailure(session, 'terminal_not_started')
          return
        }
      }
      connect()
    }
    const exited = (): void => {
      sleepingStartPaneSettled.add(session)
      if (
        useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status !== 'exited'
      ) {
        showPaneTerminalEnded(session)
      }
    }
    if (!startPaneThroughMain(session, { attach, today, refused, exited })) {
      today()
    }
  }
  if (session.deps.isVisibleRef.current) {
    startOnView()
  } else {
    // Why: a hidden pane waits for its first view, as a hidden sleeping agent does (#29459).
    session.mainPaneStartOnReveal = startOnView
  }
  return true
}
