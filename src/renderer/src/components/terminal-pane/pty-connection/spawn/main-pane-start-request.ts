// Ask main to start, wait for its bound terminal, then attach without a window-owned spawn.

import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { parseTerminalSpawnDeferral } from '#shared/terminal/pty/admission/spawn-admission-contract'
import { findDataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import {
  adoptMainBinding,
  clearPaneStartFailure,
  showPaneHostIdleStopped,
  showPaneStartFailure,
  showPaneTerminalEnded,
  waitsForMainPaneStart
} from './main-pane-start-wait'
import { paneHostWait } from './pane-vm-wake-wait'
import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'
import {
  holdsDeletedWorkspaceRestore,
  hostGuardsAutomaticRestores,
  isAutomaticPaneRestore,
  releaseDeferredCwdFence,
  takeRequestedPaneWake
} from './deferred-spawn-release'
import { mainStartsPane } from './main-starts-pane'
import { showPaneNotStartedYet } from './late-pane-terminal'
import { armPaneOwnerRetry, isPaneOwnerRefusal } from '../host-ownership/pane-owner-recovery'
import type { PaneOwnerRetryOutcome } from '../../pty-transport/pty-transport-types'
import { settlePaneStartOwner } from '@/store/terminals/tabs/creation/pane-start-owner'
import type {
  MainPaneStartThenAttachSession,
  MainPaneStartSession
} from './main-pane-start-request-session'

type MainPaneStartHandlers = {
  restoring?: boolean
  requested?: ReturnType<typeof takeRequestedPaneWake>
  /** Runs once main's start for the pane ends: the pane is bound to its terminal. */
  attach: () => void
  /** Main handed a twin's start back: the window starts it itself. */
  today?: () => void
  /** Main refused the start, or showed it failed. */
  refused?: (reason?: string) => void
  /** Main started nothing: the pane's start ran its course and its terminal ended. */
  exited?: () => void
  /** The start waits for its sleeping recipe VM or idle-stopped host, or no longer does. */
  hostWait?: (waiting: boolean) => void
}

/** Ask main and attach after its start; false preserves paired-server ownership for the caller. */
export function startPaneThroughMain(
  session: MainPaneStartSession,
  handlers: MainPaneStartHandlers
): boolean {
  const { requested, exited } = handlers
  // Reopen explicitly starts a held pane and has no automatic exit handler.
  const automatic = !!exited && !requested && isAutomaticPaneRestore(session, handlers.restoring)
  const held = holdsDeletedWorkspaceRestore(session, automatic)
  const fallback = (): boolean => {
    requested?.retry()
    if (!held || !exited) {
      return false
    }
    releaseDeferredCwdFence(session)
    exited()
    return true
  }
  const tabId = parsePaneKey(session.cacheKey)?.tabId
  if (!tabId || (held && !hostGuardsAutomaticRestores(session))) {
    return fallback()
  }
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> START THROUGH MAIN`)
  const retry = (reason?: string): void => {
    if (held) {
      releaseDeferredCwdFence(session)
    }
    requested?.retry()
    handlers.refused?.(reason)
  }
  const attach = (): void => {
    requested?.release()
    handlers.attach()
  }
  const refused = (code: string): void => {
    // Replaces the message of a start that timed out before its refusal came.
    clearPaneStartFailure(session, 'terminal_not_started')
    showPaneStartFailure(session, code)
    retry(code)
  }
  let resent = false
  const startEnded = (): void => {
    const start = useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]
    // The host put off an automatic start this one had joined, so this one never ran.
    if (!resent && start?.status === 'sleeping' && parseTerminalSpawnDeferral(start.reason ?? '')) {
      resent = true
      if (send()) {
        return
      }
    }
    attach()
  }
  const send = (): boolean =>
    sendLayoutApply(
      useAppStore.getState(),
      session.deps.worktreeId,
      { type: 'startPane', tabId, paneKey: session.cacheKey, ...(automatic ? { automatic } : {}) },
      {
        // Main's reply lands after the frame that shows the pane starting, or bound when it was live.
        apply: (result) => {
          if (session.disposed) {
            requested?.release()
            return
          }
          const failed = (reason?: string): void => {
            armHeldPaneStartRetry(session, reason)
            retry(reason)
          }
          if (waitsForMainPaneStart(session, startEnded, failed)) {
            return
          }
          if (result?.exited && handlers.exited) {
            if (held) {
              releaseDeferredCwdFence(session)
            }
            requested?.release()
            handlers.exited()
            return
          }
          adoptMainBinding(session, useAppStore.getState())
          startEnded()
        },
        asToday: () => {
          if (!fallback()) {
            if (handlers.today) {
              handlers.today()
            } else {
              refused('host_not_owned')
            }
          }
        },
        refused,
        awaitHost: paneHostWait(session, (waiting, refusal) => {
          if (refusal === 'idle-stopped') {
            showPaneHostIdleStopped(session, waiting)
          }
          handlers.hostWait?.(waiting)
        })
      }
    )
  return send() || fallback()
}

/**
 * Retry for a pane main refused to start because another terminal service may still run it. Main
 * checks again and stays the only judge. `connect` is absent when a wait already attaches the pane.
 */
export function armHeldPaneStartRetry(
  session: MainPaneStartSession,
  reason: string | undefined,
  connect?: () => Promise<boolean>
): void {
  if (!reason || !isPaneOwnerRefusal(reason)) {
    return
  }
  let shownReason = reason
  let attaching: Promise<boolean> | undefined
  const attach = async (): Promise<boolean> => {
    clearPaneStartFailure(session, shownReason)
    return connect ? connect() : true
  }
  const retry = (): Promise<PaneOwnerRetryOutcome> =>
    new Promise((resolve) => {
      const stream = session.transportStreamGeneration
      const sent = startPaneThroughMain(session, {
        // Retries waiting on the same start share one attach; a refused one is already answered.
        attach: () => {
          if (session.runtimeEnvironmentId && stream === session.transportStreamGeneration) {
            // No wait attached the pane for this start; an attach the server refused before it is still idle.
            session.transport.reopenAfterHostReturned?.()
          }
          resolve((attaching ??= attach()))
        },
        refused: (next) => {
          if (next && next !== shownReason) {
            clearPaneStartFailure(session, shownReason)
            shownReason = next
          }
          resolve(next !== undefined && isPaneOwnerRefusal(next) ? 'held' : false)
        }
      })
      if (!sent) {
        resolve(false)
      }
    })
  if (session.runtimeEnvironmentId && findDataAccountRefusal(reason)) {
    // A paired server refused its own start; its transport's reconnect would not run it again.
    session.transport.retryPaneOwner = () => (session.disposed ? null : retry())
    return
  }
  armPaneOwnerRetry(session, session.transportStreamGeneration, retry)
}

/** Bounded wait for a paired server startPane to deliver a handle before surfacing failure. */
export const ROUTED_START_WAIT_TIMEOUT_MS = 15_000

/** Delegate window-initiated wake/restart/missing-reattach starts to main; today handles panes outside main’s ownership. */
export function startPaneThroughMainThenAttach(
  session: MainPaneStartThenAttachSession,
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
    let waitsForHost = false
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
    const syncTimer = (): void => {
      if (resolved || session.runtimeEnvironmentId === null) {
        return
      }
      const status = useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status
      // Do not count the host's wake, or time the server reports the pane as starting/resuming.
      if (waitsForHost || status === 'starting' || status === 'resuming') {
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
    const attach = (): void => {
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
        // Even after the bounded wait surfaced failure, a late-resolving start still attaches its terminal
        // and clears the timeout failure card.
        attached = true
        if (timedOut) {
          clearPaneStartFailure(session, 'terminal_not_started')
        }
        // Main started a fresh terminal: follow its output, as a window start does.
        session.resetFreshSpawnFollowOutput()
        startDeferredSessionReattach(session, ptyId, { afterMainStart: true })
      } else if ((!resolved || timedOut) && session.runtimeEnvironmentId !== null) {
        showPaneNotStartedYet(session, attach)
      }
      finish(ptyId)
    }
    const sent = startPaneThroughMain(session, {
      attach,
      today: startToday,
      refused: teardown,
      hostWait: (waiting) => {
        waitsForHost = waiting
        syncTimer()
      },
      // Main never reruns a spent start: the pane shows it exited, and a user Restart starts in the window.
      exited: () => {
        if (session.deps.restartsPane) {
          startToday()
          return
        }
        showPaneTerminalEnded(session)
        teardown()
      }
    })
    if (!sent) {
      finish(today())
      return
    }
    if (!resolved && session.runtimeEnvironmentId !== null) {
      syncTimer()
      stopStartWatch = subscribeAppStoreKeys(['terminalPaneStartsByPaneKey'], syncTimer)
    }
  })
}

/** Sessions whose sleeping startPane already replied ok without leaving sleeping: never spin. */
const sleepingStartPaneSettled = new WeakSet<object>()

/** Replace window starts with main-owned starts; sleeping panes wait for first view, while held panes attach and honor refusal. */
export function defersToMainPaneStart(session: MainPaneStartSession, connect: () => void): boolean {
  const armRetry = (reason?: string): void => armHeldPaneStartRetry(session, reason)
  if (waitsForMainPaneStart(session, connect, armRetry)) {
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
  if (paneStatus !== 'sleeping' || sleepingStartPaneSettled.has(session)) {
    return false
  }
  const startOnView = (requested?: ReturnType<typeof takeRequestedPaneWake>): void => {
    session.mainPaneStartOnReveal = null
    const today = (): void => {
      settlePaneStartOwner(session.cacheKey, 'window')
      const resume = requested?.resume ?? connect
      resume()
    }
    const refused = (): void => {
      session.mainPaneStartOnReveal = () => startOnView(takeRequestedPaneWake(session, connect))
    }
    const attach = (): void => {
      if (
        useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status === 'sleeping'
      ) {
        // Main replied ok without leaving sleeping: break the startPane loop instead of recursing.
        sleepingStartPaneSettled.add(session)
        if (!session.deps.restoredPtyIdByLeafId?.[session.pane.leafId]) {
          showPaneNotStartedYet(session, connect)
          return
        }
      }
      connect()
    }
    const exited = (): void => {
      sleepingStartPaneSettled.add(session)
      showPaneTerminalEnded(session)
    }
    if (
      !startPaneThroughMain(session, { attach, today, refused, exited, requested, restoring: true })
    ) {
      today()
    }
  }
  const requested = takeRequestedPaneWake(session, connect)
  if (requested || session.deps.isVisibleRef.current) {
    startOnView(requested)
  } else {
    // Why: a hidden pane waits for its first view, as a hidden sleeping agent does (#29459).
    session.mainPaneStartOnReveal = () => startOnView(takeRequestedPaneWake(session, connect))
  }
  return true
}
