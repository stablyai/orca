// Layout-owner build: the one connect of a window tab main starts. It attaches to what main holds and never starts.

import { useAppStore } from '@/store/index'
import {
  claimFreshPaneStart,
  paneStartOwner,
  whenPaneStartOwnerSettles
} from '@/store/terminals/tabs/creation/pane-start-owner'
import type { PaneAttachReply } from '../../../../../../shared/terminal/pty/lifecycle/pane-attach-reply'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { toProcessExitStartup } from '../startup/process-exit-startup'
import { onPaneAttachMiss } from './main-pane-attach-miss'
import {
  awaitAgentStatusStartupSnapshot,
  isAgentStatusStartupSnapshotReady
} from '@/hooks/ipc-events/agent-status/agent-status-startup-snapshot'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import {
  adoptMainBinding,
  showPaneStartFailure,
  waitsForMainPaneStart
} from '../spawn/main-pane-start-wait'
import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'
import { resolveTerminalTabId } from '../terminal-tab-id'
import { writeStartupCwdFallbackNotice } from '../startup/startup-cwd-fallback-notice'
import { armPaneOwnerRetry, isPaneOwnerRefusal } from '../host-ownership/pane-owner-recovery'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/**
 * Holds the connect while main is still answering who starts the pane; true while it waits. A
 * pane main declines (`window`) runs the window's own start with the startup it captured.
 */
export function waitsForPaneStartOwner(
  session: ConnectPanePtySession,
  connect: () => void
): boolean {
  if (paneStartOwner(session.cacheKey) !== 'asking') {
    return false
  }
  if (session.paneStartOwnerWait) {
    return true
  }
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> WAIT FOR START OWNER`)
  const teardown = whenPaneStartOwnerSettles(session.cacheKey, () => {
    session.paneStartOwnerWait = null
    const index = session.waitTeardowns.indexOf(teardown)
    if (index !== -1) {
      session.waitTeardowns.splice(index, 1)
    }
    if (session.disposed) {
      return
    }
    if (paneStartOwner(session.cacheKey) === 'window' && !session.ownsStartupDraftPaste) {
      // The window starts it after all, so the window pastes its draft, as before.
      session.ownsStartupDraftPaste = session.claimStartupDraftPasteDelivery()
    }
    connect()
  })
  session.paneStartOwnerWait = teardown
  session.waitTeardowns.push(teardown)
  return true
}

export function attachesMainStartedPane(session: ConnectPanePtySession): boolean {
  return paneStartOwner(session.cacheKey) === 'main'
}

export function attachMainStartedPane(session: ConnectPanePtySession): void {
  void reattachMainStartedPane(session)
}

/** Resolves true once the pane is bound to main's terminal. */
export function reattachMainStartedPane(session: ConnectPanePtySession): Promise<boolean> {
  const generation = session.transportStreamGeneration
  return (async () => {
    if (!isAgentStatusStartupSnapshotReady()) {
      await awaitAgentStatusStartupSnapshot()
    }
    return !session.disposed && generation === session.transportStreamGeneration
      ? connectMainStartedPane(session)
      : false
  })().catch((error: unknown) => {
    if (!session.disposed) {
      session.reportError(error instanceof Error ? error.message : String(error))
    }
    return false
  })
}

/**
 * The pane's Restart (a died agent, an account switch): main stops its terminal and starts the
 * pane again through the same per-pane starter, as a new start; the pane then attaches to it.
 */
export function restartMainStartedPane(
  session: ConnectPanePtySession,
  /** Main ran nothing (a paired server's twin): the window restarts it, as before. */
  asToday?: () => void
): void {
  // Main stops the replaced terminal itself; the window must not kill it on dispose.
  const replaced = session.claimPendingReplacedPtyId()
  // One Restart sends one restartPane; a later connect of this session attaches.
  session.deps.restartsPane = undefined
  const today = asToday
    ? () => {
        if (session.disposed) {
          return
        }
        session.pendingReplacedPtyId = replaced
        session.deps.restartsPane = true
        asToday()
      }
    : () => showPaneStartFailure(session, 'host_not_owned')
  const tabId = parsePaneKey(session.cacheKey)?.tabId
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> RESTART THROUGH MAIN`)
  const sent =
    tabId !== undefined &&
    sendLayoutApply(
      useAppStore.getState(),
      session.deps.worktreeId,
      { type: 'restartPane', tabId, paneKey: session.cacheKey },
      {
        apply: (_result, origin) => {
          if (session.disposed) {
            return
          }
          if (origin?.routed) {
            reattachRoutedPaneAfterStart(session, replaced)
            return
          }
          attachMainStartedPane(session)
        },
        asToday: today,
        refused: (code) => showPaneStartFailure(session, code)
      }
    )
  if (!sent) {
    today()
  }
}

export const ROUTED_RESTART_BIND_TIMEOUT_MS = 10_000

function reattachRoutedPaneAfterStart(
  session: ConnectPanePtySession,
  replacedPtyId: string | null
): void {
  const attach = (): void => {
    if (session.disposed) {
      return
    }
    adoptMainBinding(session, useAppStore.getState())
    const ptyId = session.deps.restoredPtyIdByLeafId?.[session.pane.leafId] ?? null
    if (ptyId && ptyId !== replacedPtyId) {
      session.resetFreshSpawnFollowOutput()
      startDeferredSessionReattach(session, ptyId, { afterMainStart: true })
      return
    }
    let settled = false
    const finish = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      unsubscribe()
      const idx = session.waitTeardowns.indexOf(teardown)
      if (idx !== -1) {
        session.waitTeardowns.splice(idx, 1)
      }
    }
    const teardown = (): void => finish()
    const unsubscribe = useAppStore.subscribe((state) => {
      const tabId = resolveTerminalTabId(state, session.deps.tabId)
      const nextPtyId =
        state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[session.pane.leafId] ?? null
      const start = state.terminalPaneStartsByPaneKey[session.cacheKey]
      const status = start?.status
      if (status === 'failed') {
        finish()
        showPaneStartFailure(session, start.reason)
        return
      }
      if (
        !nextPtyId ||
        nextPtyId === replacedPtyId ||
        status === 'starting' ||
        status === 'resuming'
      ) {
        return
      }
      finish()
      if (!session.disposed) {
        adoptMainBinding(session, state)
        session.resetFreshSpawnFollowOutput()
        startDeferredSessionReattach(session, nextPtyId, { afterMainStart: true })
      }
    })
    // Bound wait so a restart whose replacement handle never arrives surfaces a failure instead of hanging blank (S3).
    const timeout = setTimeout(() => {
      finish()
      showPaneStartFailure(session, 'terminal_not_started')
    }, ROUTED_RESTART_BIND_TIMEOUT_MS)
    session.waitTeardowns.push(teardown)
  }
  if (!waitsForMainPaneStart(session, attach)) {
    attach()
  }
}

async function connectMainStartedPane(session: ConnectPanePtySession): Promise<boolean> {
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> ATTACH MAIN-STARTED PANE`)
  session.allowInitialIdleCacheSeed = true
  // Main judged this terminal at its start: the reattach result never asks main to start it again.
  const mainStartAttach = {}
  session.mainStartAttach = mainStartAttach
  const preSignalPromise = window.api.pty
    .declarePendingPaneSerializer(session.cacheKey)
    .catch(() => null)
  const answered: { reply: PaneAttachReply<unknown> | null } = { reply: null }
  let paneOwnerRefusal = false
  const outputCallbacks = session.captureTransportOutputCallbacks(
    (message: string) => {
      if (isPaneOwnerRefusal(message)) {
        paneOwnerRefusal = true
      }
      session.reportError(message)
    },
    // As the window's own start: an exit it attaches to reads its startup (Git Bash capacity).
    toProcessExitStartup(session.paneStartup),
    null
  )
  session.beginReattachLiveDataDeferral(outputCallbacks.generation)
  session.transportConnectInFlightSince = Date.now()
  const isCurrent = (): boolean =>
    !session.disposed &&
    session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport &&
    outputCallbacks.generation === session.transportStreamGeneration
  const abandon = async (): Promise<void> => {
    session.finishReattachLiveDataDeferral(false, outputCallbacks.generation)
    const gen = await preSignalPromise
    if (typeof gen === 'number') {
      void window.api.pty.clearPendingPaneSerializer(session.cacheKey, gen).catch(() => {})
    }
  }
  try {
    const result = await Promise.resolve(
      session.transport.connect({
        url: '',
        cols: session.cols,
        rows: session.rows,
        ...(session.shouldDeclareHiddenAtSpawn() ? { initiallyHidden: true } : {}),
        attachPane: {
          onReply: (answer) => {
            answered.reply = answer
          }
        },
        callbacks: outputCallbacks.callbacks
      })
    ).finally(() => {
      session.transportConnectInFlightSince = null
    })
    if (!isCurrent()) {
      await abandon()
      return false
    }
    const answer = answered.reply
    if (!result || !answer || answer.state !== 'attached') {
      await abandon()
      if (answer && answer.state !== 'attached') {
        onPaneAttachMiss(session, answer, () => reattachMainStartedPane(session))
      } else if (paneOwnerRefusal) {
        armPaneOwnerRetry(session, outputCallbacks.generation, () =>
          reattachMainStartedPane(session)
        )
      }
      return false
    }
    // Main's terminal is new to this pane: follow its output, as a window start does.
    session.resetFreshSpawnFollowOutput()
    const ptyId = typeof result === 'object' && 'id' in result ? result.id : null
    if (ptyId && claimFreshPaneStart(session.cacheKey)) {
      // The start this window asked for, as its own spawn would be: an untouched exit keeps the tab.
      session.spawnedFreshPtyId = ptyId
    }
    const accepted = await session.handleReattachResult(
      result,
      ptyId,
      null,
      outputCallbacks.generation,
      outputCallbacks.launchContext
    )
    if (accepted && isCurrent()) {
      writeStartupCwdFallbackNotice(session, result)
      // The startup this pane captured seeds what its own start would have shown, unless the agent
      // already reported a status of its own; main's published status covers a later mount.
      if (!useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey)) {
        session.applyInitialAgentStatus()
      }
    }
    session.finishReattachLiveDataDeferral(accepted, outputCallbacks.generation)
    const gen = await preSignalPromise
    if (typeof gen === 'number') {
      if (!accepted) {
        await window.api.pty.clearPendingPaneSerializer(session.cacheKey, gen).catch(() => {})
      } else {
        const restores =
          typeof result === 'object' &&
          ('snapshot' in result || 'replay' in result || 'coldRestore' in result)
        await (restores && ptyId
          ? session.settlePaneSerializerAfterReplay(ptyId, gen)
          : window.api.pty.settlePaneSerializer(session.cacheKey, gen))
      }
    }
    return accepted
  } catch (error) {
    await abandon()
    const message = error instanceof Error ? error.message : String(error)
    if (isCurrent() && isPaneOwnerRefusal(message)) {
      session.reportError(message)
      armPaneOwnerRetry(session, outputCallbacks.generation, () => reattachMainStartedPane(session))
      return false
    }
    throw error
  } finally {
    if (session.mainStartAttach === mainStartAttach) {
      session.mainStartAttach = null
    }
  }
}
