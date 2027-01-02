// The one connect of a window tab main starts. It attaches to what main holds and never starts.

import { useAppStore } from '@/store/index'
import {
  claimFreshPaneStart,
  paneStartOwner,
  whenPaneStartOwnerSettles
} from '@/store/terminals/tabs/creation/pane-start-owner'
import type { PaneAttachReply } from '#shared/terminal/pty/lifecycle/pane-attach-reply'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { errorMessage } from '#shared/errors/error-message'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { toProcessExitStartup } from '../startup/process-exit-startup'
import { onPaneAttachMiss, type MainPaneAttachMissSession } from './main-pane-attach-miss'
import {
  awaitAgentStatusStartupSnapshot,
  isAgentStatusStartupSnapshotReady
} from '@/hooks/ipc-events/agent-status/agent-status-startup-snapshot'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import { showPaneStartFailure } from '../spawn/main-pane-start-wait'
import {
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  notifyConfirmedCodexRestartRecovery,
  handleWindowsCodexRestartError,
  settleKeptWindowsCodexRestartPty
} from '@/lib/agent-session/accounts/windows-codex-restart-refusal'
import { reattachRoutedPaneAfterStart } from './routed-pane-restart-reattach'
import { writeStartupCwdFallbackNotice } from '../startup/startup-cwd-fallback-notice'
import { armPaneOwnerRetry, isPaneOwnerRefusal } from '../host-ownership/pane-owner-recovery'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneAttachAttempt, PaneSessionBase } from '../pane-session-field-groups'

export type MainPaneAttach = {
  mainStartAttach?: { keepsOutput?: boolean } | null
  /** Agent Sleep saved this pane's text; the wake's paint shows it once. */
  wokenFromSleep?: boolean
  paneStartOwnerWait?: (() => void) | null
}

type WaitsForPaneStartOwnerSession = PaneSessionBase &
  MainPaneAttach &
  Pick<
    ConnectPanePtySession,
    'waitTeardowns' | 'ownsStartupDraftPaste' | 'claimStartupDraftPasteDelivery'
  >

/**
 * Holds the connect while main is still answering who starts the pane; true while it waits. A
 * pane main declines (`window`) runs the window's own start with the startup it captured.
 */
export function waitsForPaneStartOwner(
  session: WaitsForPaneStartOwnerSession,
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

export function attachesMainStartedPane(session: Pick<ConnectPanePtySession, 'cacheKey'>): boolean {
  return paneStartOwner(session.cacheKey) === 'main'
}

export type MainPaneAttachSession = PaneAttachAttempt &
  MainPaneAttachMissSession &
  Pick<
    ConnectPanePtySession,
    | 'claimPendingReplacedPtyId'
    | 'pendingStartupCommand'
    | 'tabGeneration'
    | 'transportOptions'
    | 'resetFreshSpawnFollowOutput'
    | 'terminalRecoveryGeneration'
    | 'pendingSpawnDeferral'
    | 'enterSpawnDeferredSleep'
    | 'mergeStartupEnvWithPaneIdentity'
    | 'spawnedFreshPtyId'
    | 'applyInitialAgentStatus'
    | 'startFreshColdRestoreAgentResume'
  >

export function attachMainStartedPane(session: MainPaneAttachSession): void {
  void reattachMainStartedPane(session)
}

/** Resolves true once the pane is bound to main's terminal. */
export function reattachMainStartedPane(
  session: MainPaneAttachSession,
  restarted = false
): Promise<boolean> {
  const generation = session.transportStreamGeneration
  return (async () => {
    if (!isAgentStatusStartupSnapshotReady()) {
      await awaitAgentStatusStartupSnapshot()
    }
    return !session.disposed && generation === session.transportStreamGeneration
      ? connectMainStartedPane(session, restarted)
      : false
  })().catch((error: unknown) => {
    if (!session.disposed) {
      session.reportError(errorMessage(error))
    }
    return false
  })
}

/**
 * The pane's Restart (a died agent, an account switch): main stops its terminal and starts the
 * pane again through the same per-pane starter, as a new start; the pane then attaches to it.
 */
export function restartMainStartedPane(
  session: MainPaneAttachSession,
  /** Main ran nothing (a paired server's twin): the window restarts it, as before. */
  asToday?: () => void
): void {
  // Main stops the replaced terminal itself; fall back to the saved binding after markExited() clears transport ptyId.
  const replaced =
    session.claimPendingReplacedPtyId() ??
    session.deps.restoredPtyIdByLeafId?.[session.pane.leafId] ??
    null
  const attemptGeneration = session.transportStreamGeneration
  // One Restart sends one restartPane; a later connect of this session attaches.
  session.deps.restartsPane = undefined
  session.userRestart = false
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
  // Carry fresh-launchable account-switch agents so plain-shell panes without hooks relaunch the agent.
  const launchAgent =
    session.paneStartup?.launchAgent === 'codex' ||
    session.paneStartup?.launchAgent === 'antigravity'
      ? session.paneStartup.launchAgent
      : undefined
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> RESTART THROUGH MAIN`)
  const sent =
    tabId !== undefined &&
    sendLayoutApply(
      useAppStore.getState(),
      session.deps.worktreeId,
      {
        type: 'restartPane',
        tabId,
        paneKey: session.cacheKey,
        ...(launchAgent ? { launchAgent } : {})
      },
      {
        apply: (result, origin) => {
          if (session.disposed) {
            return
          }
          if (origin?.routed) {
            reattachRoutedPaneAfterStart(session, replaced)
            return
          }
          void reattachMainStartedPane(session, true).then((attached) => {
            if (attached && result.keptOldAccount && result.ptyId && !session.disposed) {
              notifyConfirmedCodexRestartRecovery(result.ptyId, replaced)
            }
          })
        },
        asToday: today,
        refused: (code) => {
          if (!code.startsWith(CODEX_WINDOWS_RESTART_UNAVAILABLE)) {
            return showPaneStartFailure(session, code)
          }
          session.deps.releaseResumeInPlace?.()
          const attach = () => attachMainStartedPane(session)
          handleWindowsCodexRestartError(code, replaced, session, (id) =>
            settleKeptWindowsCodexRestartPty(id, session, attemptGeneration, null, attach)
          )
        }
      }
    )
  if (!sent) {
    today()
  }
}

async function connectMainStartedPane(
  session: MainPaneAttachSession,
  restarted: boolean
): Promise<boolean> {
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> ATTACH MAIN-STARTED PANE`)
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
  session.reattachDeferral.begin(outputCallbacks.generation)
  session.transportConnectInFlightSince = Date.now()
  const isCurrent = (): boolean =>
    !session.disposed &&
    session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport &&
    outputCallbacks.generation === session.transportStreamGeneration
  const abandon = async (): Promise<void> => {
    session.reattachDeferral.finish(false, outputCallbacks.generation)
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
        onPaneAttachMiss(session, answer, () => reattachMainStartedPane(session, restarted))
      } else if (paneOwnerRefusal) {
        armPaneOwnerRetry(session, outputCallbacks.generation, () =>
          reattachMainStartedPane(session, restarted)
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
      restarted = true
    }
    session.transport.earlyPaste?.shellStarted(ptyId, restarted)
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
    session.reattachDeferral.finish(accepted, outputCallbacks.generation)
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
    const message = errorMessage(error)
    if (isCurrent() && isPaneOwnerRefusal(message)) {
      session.reportError(message)
      armPaneOwnerRetry(session, outputCallbacks.generation, () =>
        reattachMainStartedPane(session, restarted)
      )
      return false
    }
    throw error
  } finally {
    if (session.mainStartAttach === mainStartAttach) {
      session.mainStartAttach = null
    }
  }
}
