// Layout-owner build: the one connect of a window tab main starts. It attaches to what main holds and never starts.

import { useAppStore } from '@/store/index'
import {
  paneStartFailure,
  paneStartOwner,
  whenPaneStartOwnerSettles
} from '@/store/terminals/tabs/creation/pane-start-owner'
import type {
  PaneAttachMiss,
  PaneAttachReply
} from '../../../../../../shared/terminal/pty/lifecycle/pane-attach-reply'
import type { PaneLaunchFacts } from '../../../../../../shared/terminal/pty/lifecycle/pane-launch-facts'
import {
  awaitAgentStatusStartupSnapshot,
  isAgentStatusStartupSnapshotReady
} from '@/hooks/ipc-events/agent-status/agent-status-startup-snapshot'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import { showPaneStartFailure } from '../spawn/main-pane-start-wait'
import { startPaneThroughMain } from '../spawn/main-pane-start-request'
import { writeStartupCwdFallbackNotice } from '../startup/startup-cwd-fallback-notice'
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
  const generation = session.transportStreamGeneration
  void (async () => {
    if (!isAgentStatusStartupSnapshotReady()) {
      await awaitAgentStatusStartupSnapshot()
    }
    if (!session.disposed && generation === session.transportStreamGeneration) {
      await connectMainStartedPane(session)
    }
  })().catch((error: unknown) => {
    if (!session.disposed) {
      session.reportError(error instanceof Error ? error.message : String(error))
    }
  })
}

async function connectMainStartedPane(session: ConnectPanePtySession): Promise<void> {
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> ATTACH MAIN-STARTED PANE`)
  session.allowInitialIdleCacheSeed = true
  // Main judged this terminal at its start: the reattach result never asks main to start it again.
  const mainStartAttach = {}
  session.mainStartAttach = mainStartAttach
  const preSignalPromise = window.api.pty
    .declarePendingPaneSerializer(session.cacheKey)
    .catch(() => null)
  const answered: { reply: PaneAttachReply<unknown> | null } = { reply: null }
  const outputCallbacks = session.captureTransportOutputCallbacks(
    (message: string) => session.reportError(message),
    null,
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
      return
    }
    const answer = answered.reply
    if (!result || !answer || answer.state !== 'attached') {
      await abandon()
      if (answer && answer.state !== 'attached') {
        onPaneAttachMiss(session, answer)
      }
      return
    }
    session.mainLaunchFacts = launchFactsOf(answer)
    // Main's terminal is new to this pane: follow its output, as a window start does.
    session.resetFreshSpawnFollowOutput()
    const ptyId = typeof result === 'object' && 'id' in result ? result.id : null
    const accepted = await session.handleReattachResult(
      result,
      ptyId,
      null,
      outputCallbacks.generation,
      outputCallbacks.launchContext
    )
    if (accepted && isCurrent()) {
      writeStartupCwdFallbackNotice(session, result)
      // The one attach site seeds what the pane's own start would have shown, unless the agent
      // already reported a status of its own.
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
  } finally {
    if (session.mainStartAttach === mainStartAttach) {
      session.mainStartAttach = null
    }
  }
}

function launchFactsOf(reply: PaneAttachReply<unknown>): PaneLaunchFacts | undefined {
  return reply.state === 'attached' && 'launch' in reply && reply.launch ? reply.launch : undefined
}

/** Main's answer, shown as main's frames show it; none of these is an error or a recovery. */
function onPaneAttachMiss(session: ConnectPanePtySession, miss: PaneAttachMiss): void {
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> MAIN HOLDS ${miss.state}`)
  switch (miss.state) {
    case 'failed':
    case 'held':
      showPaneStartFailure(session, miss.reason)
      return
    case 'sleeping': {
      // As a slept agent: main starts it on the pane's first view, then the pane attaches.
      const start = (): void => {
        session.mainPaneStartOnReveal = null
        startPaneThroughMain(session, { attach: () => attachMainStartedPane(session) })
      }
      if (session.deps.isVisibleRef.current) {
        start()
      } else {
        session.mainPaneStartOnReveal = start
      }
      break
    }
    case 'exited':
      // Main's start ran and its terminal is gone; nothing runs it again but a user act.
      return
    case 'unstarted':
    case 'unknown': {
      // A start main refused before it held anything; otherwise main's next binding brings one.
      const failure = paneStartFailure(session.cacheKey)
      if (failure) {
        showPaneStartFailure(session, failure)
        return
      }
      reattachOnBinding(session)
    }
  }
}

/** Attach again once main's frame binds the pane, once. */
function reattachOnBinding(session: ConnectPanePtySession): void {
  const bound = (state: ReturnType<typeof useAppStore.getState>): boolean =>
    Boolean(state.terminalLayoutsByTabId[session.deps.tabId]?.ptyIdsByLeafId?.[session.pane.leafId])
  if (bound(useAppStore.getState())) {
    return
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (!bound(state)) {
      return
    }
    unsubscribe()
    const index = session.waitTeardowns.indexOf(unsubscribe)
    if (index !== -1) {
      session.waitTeardowns.splice(index, 1)
    }
    if (!session.disposed) {
      attachMainStartedPane(session)
    }
  })
  session.waitTeardowns.push(unsubscribe)
}
