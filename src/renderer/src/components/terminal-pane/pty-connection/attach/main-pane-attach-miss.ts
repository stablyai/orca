// What a main-started pane shows when main held no terminal for it to attach.

import { useAppStore } from '@/store/index'
import {
  paneStartFailure,
  paneStartOwner,
  settlePaneStartOwner,
  notePaneStartedByMainForWindow,
  takePaneStartAtFirstConnect
} from '@/store/terminals/tabs/creation/pane-start-owner'
import type { PaneAttachMiss } from '#shared/terminal/pty/lifecycle/pane-attach-reply'
import { NEWER_DAEMON_HOLD_ERROR } from '#shared/terminal/daemon/newer-daemon-hold'
import { wslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import {
  clearOfflineStartFailure,
  joinsLateMainPaneStart,
  showPaneStartFailure,
  showPaneTerminalEnded,
  waitsForMainPaneStart
} from '../spawn/main-pane-start-wait'
import { takeRequestedPaneWake } from '../spawn/deferred-spawn-release'
import { armHeldPaneStartRetry, startPaneThroughMain } from '../spawn/main-pane-start-request'
import {
  holdForNewerDaemon,
  type NewerDaemonHoldPaneSession
} from '../spawn/newer-daemon-hold-pane'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import type { MainPaneStartSession } from '../spawn/main-pane-start-request-session'

type Reattach = () => Promise<boolean>

/** Sessions whose attach-miss startPane already replied ok without binding a terminal: never spin. */
const attachMissStartPaneSettled = new WeakSet<object>()

function boundPtyId(session: PaneSessionBase): string | undefined {
  return useAppStore.getState().terminalLayoutsByTabId[session.deps.tabId]?.ptyIdsByLeafId?.[
    session.pane.leafId
  ]
}

export type MainPaneAttachMissSession = MainPaneStartSession &
  MainPaneAttachMiss &
  NewerDaemonHoldPaneSession

/** Main's answer, shown as main's frames show it; none of these is an error or a recovery. */
export function onPaneAttachMiss(
  session: MainPaneAttachMissSession,
  miss: PaneAttachMiss,
  reattach: Reattach
): void {
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> MAIN HOLDS ${miss.state}`)
  switch (miss.state) {
    case 'held': {
      const heldPtyId = boundPtyId(session)
      if (heldPtyId && (miss.reason ?? NEWER_DAEMON_HOLD_ERROR) === NEWER_DAEMON_HOLD_ERROR) {
        // A newer build's terminal service may still run it: the Reopen card, as for a restore.
        // Reopen: once the newer build let go, main starts the pane again, then the pane attaches.
        holdForNewerDaemon(session, heldPtyId, () => startHeldPaneThroughMain(session, reattach))
        break
      }
      showPaneStartFailure(session, miss.reason)
      armHeldPaneStartRetry(session, miss.reason, reattach)
      break
    }
    case 'failed': {
      const armRetry = (reason?: string): void => armHeldPaneStartRetry(session, reason)
      // Main starts the pane again once the bridge is back online; its status may lag this answer.
      if (!wslBridgeOfflineRefusal(miss.reason)) {
        showPaneStartFailure(session, miss.reason)
        armHeldPaneStartRetry(session, miss.reason, reattach)
      } else if (!waitsForMainPaneStart(session, () => void reattach(), armRetry)) {
        showPaneStartFailure(session, miss.reason)
        reattachOnBinding(
          session,
          () => {
            clearOfflineStartFailure(session, miss.reason)
            return reattach()
          },
          () => joinsLateMainPaneStart(session, miss.reason, () => void reattach(), armRetry)
        )
      }
      break
    }
    case 'exited':
      // Main's start ran and its terminal is gone; surface the Restart/Close overlay unless store state already shows it.
      showPaneTerminalEnded(session)
      break
    case 'unstarted':
    case 'unknown': {
      if (
        miss.state === 'unstarted' &&
        paneStartOwner(session.cacheKey) === undefined &&
        !boundPtyId(session) &&
        !attachMissStartPaneSettled.has(session)
      ) {
        // Unbound, and no start of it in flight from this window (restored, reloaded, main's own tab).
        startOnFirstView(session, reattach)
        break
      }
      // A start main refused before it held anything; otherwise main's binding brings one.
      const failure = paneStartFailure(session.cacheKey)
      if (failure) {
        showPaneStartFailure(session, failure)
        armHeldPaneStartRetry(session, failure, reattach)
        break
      }
      reattachOnBinding(session, reattach)
      break
    }
    case 'sleeping':
      if (attachMissStartPaneSettled.has(session)) {
        if (!boundPtyId(session)) {
          showPaneStartFailure(session, 'terminal_not_started')
        }
        reattachOnBinding(session, reattach)
        break
      }
      // As a slept agent: main starts it on the pane's first view, then the pane attaches.
      startOnFirstView(session, reattach)
  }
}

function startOnFirstView(session: MainPaneAttachMissSession, reattach: Reattach): void {
  let requested = takeRequestedPaneWake(session)
  // A paired server's twin no window start asked about: main started nothing, so the window does.
  const today =
    paneStartOwner(session.cacheKey) === undefined
      ? () => {
          if (session.disposed) {
            return
          }
          settlePaneStartOwner(session.cacheKey, 'window')
          if (requested) {
            requested.resume()
          } else {
            void session.startFreshSpawn()
          }
        }
      : undefined
  // A tab this window created in a workspace it was not showing starts when its pane mounts, as before.
  const createdHere = takePaneStartAtFirstConnect(session.cacheKey)
  const start = (): void => {
    session.mainPaneStartOnReveal = null
    requested ??= takeRequestedPaneWake(session)
    const sent = startPaneThroughMain(session, {
      requested,
      restoring: !createdHere,
      refused: () => {
        if (!requested) {
          return
        }
        requested = undefined
        session.mainPaneStartOnReveal = start
      },
      attach: () => {
        attachMissStartPaneSettled.add(session)
        if (createdHere) {
          // As the window's own spawn was: an untouched exit keeps the tab and its error.
          notePaneStartedByMainForWindow(session.cacheKey)
        }
        void reattach()
      },
      exited: () => {
        attachMissStartPaneSettled.add(session)
        showPaneTerminalEnded(session)
      },
      ...(today ? { today } : {})
    })
    // Not sent (no local owner to ask): never leave the pane unstarted without a word.
    if (!sent) {
      if (today) {
        today()
      } else {
        showPaneStartFailure(session, 'host_not_owned')
      }
    }
  }
  if (requested || createdHere || session.deps.isVisibleRef.current) {
    start()
  } else {
    session.mainPaneStartOnReveal = start
  }
}

export type MainPaneAttachMiss = {
  mainAttachTriedPtyIds?: Set<string>
}

type ReattachOnBindingSession = PaneSessionBase &
  MainPaneAttachMiss &
  Pick<ConnectPanePtySession, 'waitTeardowns'>

/**
 * Attach again to the terminal main binds the pane to, once per terminal: the binding may have
 * landed while this attach was in flight, and a binding already tried never loops. `handedOver`: true
 * once something else waits for the pane instead.
 */
function reattachOnBinding(
  session: ReattachOnBindingSession,
  reattach: Reattach,
  handedOver: () => boolean = () => false
): void {
  const tried: Set<string> = (session.mainAttachTriedPtyIds ??= new Set<string>())
  const untried = (): string | undefined => {
    const ptyId = boundPtyId(session)
    return ptyId && !tried.has(ptyId) ? ptyId : undefined
  }
  const now = untried()
  if (now) {
    tried.add(now)
    void reattach()
    return
  }
  let settled = false
  const unsubscribe = useAppStore.subscribe(() => {
    if (settled) {
      return
    }
    // Set first: handing over can write the store, which calls this again.
    settled = true
    const over = !session.disposed && handedOver()
    const next = over ? undefined : untried()
    settled = over || next !== undefined
    if (!settled) {
      return
    }
    unsubscribe()
    const index = session.waitTeardowns.indexOf(unsubscribe)
    if (index !== -1) {
      session.waitTeardowns.splice(index, 1)
    }
    if (!next) {
      return
    }
    tried.add(next)
    if (!session.disposed) {
      void reattach()
    }
  })
  session.waitTeardowns.push(unsubscribe)
}

function startHeldPaneThroughMain(
  session: MainPaneAttachMissSession,
  reattach: Reattach
): Promise<{ reopened: boolean; agentResumed: false }> {
  return new Promise((resolve) => {
    const settle = (reopened: boolean): void => resolve({ reopened, agentResumed: false })
    const sent = startPaneThroughMain(session, {
      attach: () => void reattach().then(settle),
      refused: () => settle(false)
    })
    if (!sent) {
      settle(false)
    }
  })
}
