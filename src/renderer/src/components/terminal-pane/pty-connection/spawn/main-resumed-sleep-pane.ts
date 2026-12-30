// A slept workspace's pane: main resumes its agent, and this window only attaches to that terminal.

import { isDataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
import { useAppStore } from '@/store/index'
import { readTerminalSpawnDeferral } from '../../../../../../shared/terminal/pty/admission/spawn-admission-contract'
import {
  isAutomaticPaneRestore,
  paneTeardownStarted,
  releaseDeferredCwdFence
} from './deferred-spawn-release'
import { findTerminalTabForPane } from '../terminal-tab-id'
import { isHostMirroredSleepingRecord } from '@/lib/agent-session/resume/host-mirrored-pane-liveness'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import {
  isWorkspaceSleepRecord,
  WORKTREE_TERMINALS_SLEEPING_ERROR
} from '../../../../../../shared/workspace/lifecycle/workspace-sleep'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { ColdRestoreAgentResumeStartup, FreshSpawnOptions } from '../startup/fresh-spawn-types'
import {
  clearPaneStartFailure,
  showPaneStartFailure,
  showPaneTerminalEnded
} from './main-pane-start-wait'
import { armPaneOwnerRetry } from '../host-ownership/pane-owner-recovery'
import { mainStartsLocalPane } from './main-starts-pane'
import { reattachMainStartedPane, type MainPaneAttachSession } from '../attach/main-pane-attach'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

/** The pane this resume would start, when main holds its record: a workspace sleep's, here. */
export function mainResumedSleepPane(
  session: PaneSessionBase & Pick<ConnectPanePtySession, 'runtimeEnvironmentId'>,
  startup: ColdRestoreAgentResumeStartup | null
): { worktreeId: string; tabId: string; leafId: string } | null {
  const record = startup?.useLiveEntry ? undefined : startup?.sleepingRecordEntry?.record
  const pane = parsePaneKey(session.cacheKey)
  // Why: a paired server's pane is that server's to resume, through its own window or main.
  if (
    !record ||
    !pane ||
    !isWorkspaceSleepRecord(record) ||
    isHostMirroredSleepingRecord(record) ||
    session.runtimeEnvironmentId
  ) {
    return null
  }
  return { worktreeId: session.deps.worktreeId, tabId: pane.tabId, leafId: pane.leafId }
}

type CurrentSleepPaneSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'tabGeneration' | 'transportStreamGeneration' | 'executionHostId'>

export function isMainResumedSleepPaneCurrent(
  session: CurrentSleepPaneSession,
  startup: ColdRestoreAgentResumeStartup,
  generation?: number,
  settlingRemoval = false
): boolean {
  const tab = findTerminalTabForPane(
    useAppStore.getState(),
    session.deps.worktreeId,
    session.deps.tabId
  )
  return (
    !session.disposed &&
    (settlingRemoval || !paneTeardownStarted(session)) &&
    !startup.resumeSource?.cancelled &&
    (startup.isCurrent?.() ?? true) &&
    (tab?.generation ?? 0) === session.tabGeneration &&
    (generation === undefined || generation === session.transportStreamGeneration)
  )
}

export type MainResumedSleepPaneSession = MainPaneAttachSession &
  Pick<
    ConnectPanePtySession,
    'showSessionRestoredBanner' | 'tabGeneration' | 'unservedSshTargetId' | 'legacyRelayBridgePtyId'
  >

/** Asks main to resume the pane, then spawns it plainly so the spawn attaches to main's terminal. */
export async function attachToMainResumedSleepPane(
  session: MainResumedSleepPaneSession,
  pane: { worktreeId: string; tabId: string; leafId: string },
  startup: ColdRestoreAgentResumeStartup,
  options: FreshSpawnOptions,
  automatic?: boolean
): Promise<string | null> {
  const generation = session.transportStreamGeneration
  const isCurrent = (): boolean => isMainResumedSleepPaneCurrent(session, startup)
  if (!isCurrent()) {
    return null
  }
  const visibleAtSpawn = session.deps.isVisibleRef.current === true
  const passive = isAutomaticPaneRestore(session)
  let resumed: boolean | 'removing' = false
  try {
    resumed = await window.api.worktrees.resumeSleptPane(
      passive ? { ...pane, passive } : pane,
      automatic
    )
  } catch (error: unknown) {
    if (!isCurrent() || generation !== session.transportStreamGeneration) {
      return null
    }
    const deferral = readTerminalSpawnDeferral(error)
    if (deferral) {
      session.enterSpawnDeferredSleep(deferral, startup, options, visibleAtSpawn)
      return null
    }
    const detail = readIpcErrorDetail(error)
    if (detail && isDataAccountRefusal(detail)) {
      showPaneStartFailure(session, detail)
      armPaneOwnerRetry(session, generation, async () => {
        const ptyId = await attachToMainResumedSleepPane(session, pane, startup, options)
        if (ptyId) {
          clearPaneStartFailure(session, detail)
        }
        return ptyId !== null
      })
      releaseDeferredCwdFence(session)
      session.settlePaneAttachAttempt?.('failed')
      return null
    }
    if (automatic && detail !== WORKTREE_TERMINALS_SLEEPING_ERROR) {
      throw error
    }
  }
  if (!isMainResumedSleepPaneCurrent(session, startup, generation, resumed === 'removing')) {
    return null
  }
  if (resumed === 'removing' || (automatic && !resumed)) {
    if (resumed === 'removing') {
      showPaneTerminalEnded(session)
    }
    releaseDeferredCwdFence(session)
    session.settlePaneAttachAttempt?.('failed')
    return null
  }
  const ptyId = mainStartsLocalPane(session, null)
    ? // Attach only: a resume main refused or whose terminal ended never becomes a window start.
      (await reattachMainStartedPane(session)) && isCurrent()
      ? session.transport.getPtyId()
      : null
    : await session.startFreshSpawn(null, options)
  if (isCurrent() && resumed && ptyId) {
    session.showSessionRestoredBanner()
    // Main keeps its record; the window's mirror of it is spent.
    if (startup.sleepingRecordEntry) {
      useAppStore.getState().clearSleepingAgentSession(startup.sleepingRecordEntry.paneKey)
    }
  }
  return ptyId
}
