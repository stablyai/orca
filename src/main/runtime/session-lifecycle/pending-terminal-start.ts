import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { isWorktreeTerminalsSleepingError } from '#shared/workspace/lifecycle/workspace-sleep'
import { holderOfTabList } from '../session-tabs/person/person-workspace-target'
import type {
  MobileTerminalCommand,
  MobileTerminalResumeCommand
} from '../terminal/launch/mobile-terminal-startup'
import type { OwnedMobileTerminals } from '../terminal/launch/owned-mobile-terminals'
import type { RestoredPaneTrigger } from '../terminal/recovery/restored-pane-start'
import { claimMovedPaneHistorySession } from './projection/moved-pane-history-claim'
import { markResumedRecordLive, trackPaneResume } from './projection/sleep-record-pane-claim'
import type { RestoredPanesDeps } from './restored-panes-contract'

type PendingTerminalTrigger = RestoredPaneTrigger & {
  sessionId?: string
  wasReplaced: (ptyId: string) => boolean
  presentation?: 'background'
}

type AgentStartup = MobileTerminalCommand | MobileTerminalResumeCommand
type CreateOptions = NonNullable<Parameters<OwnedMobileTerminals['create']>[3]>

/** Starts a pending terminal row in its own pane, resuming the agent the host recorded there. */
export async function startPendingTerminal(
  deps: RestoredPanesDeps,
  worktreeId: string,
  tab: RuntimeMobileSessionTerminalTab,
  trigger: PendingTerminalTrigger
): Promise<RuntimeMobileSessionCreateTerminalResult> {
  const { host, catalog, sessions, tabs, launches, resume, mobileTerminals, recovery } = deps
  const { automatic = false, targetsHost = false, sessionId, wslUserAct } = trigger
  // Recover undelivered startup commands (#7587) or recorded agent sessions (#27147, #27777); live-session attach skips startup commands, preventing double launches.
  const { startup: resumeStartup, sleepWake } = await resume().paneOwnedResume.resolveStartup(
    worktreeId,
    tab,
    trigger.resumeHint,
    trigger.reboot,
    trigger.preKillResume
  )
  const paneKey = `${tab.parentTabId}:${tab.leafId}`
  const session = sessions.getWorkspaceSessionForWorktree(worktreeId)
  const resumedRecord =
    resumeStartup && 'resumeProviderSession' in resumeStartup
      ? session?.sleepingAgentSessionsByPaneKey?.[paneKey]
      : undefined
  let agentStartup: AgentStartup = resumeStartup ?? {}
  const paneResume = trackPaneResume(
    resumeStartup,
    trigger.reboot?.onResume,
    automatic ? undefined : sleepWake
  )
  const home = `id:${holderOfTabList(worktreeId).home}`
  const resolveLaunchScope = () =>
    catalog.resolveTerminalWorkspaceLaunchScope(home, undefined, { wslUserAct, reopensPane: true })
  const fallbackLaunchAgent = tab.launchAgent ?? trigger.fallbackLaunchAgent
  if (resumeStartup === undefined && tab.launchAgentCopy && !fallbackLaunchAgent) {
    throw new Error(`Unknown agent copy "${tab.launchAgentCopy}"`)
  }
  if (resumeStartup === undefined && fallbackLaunchAgent) {
    let workspace
    try {
      workspace = await resolveLaunchScope()
      agentStartup = await launches().resolveMobileSessionTerminalCommand(workspace, {
        agent: fallbackLaunchAgent,
        restoreAgentCopy: tab.launchAgentCopy
      })
    } catch (error) {
      if (tab.launchAgentCopy) {
        throw error
      }
      // Disabled/unresolvable agents fall back to a tappable shell; runtime repair errors still refuse rather than hide failure under an agent icon.
      if (workspace) {
        launches().resolveAgentLaunchRuntime(workspace, fallbackLaunchAgent)
      }
    }
  }
  const hostId = sessions.sessionHostIdOf(worktreeId)
  let dispatched = false
  try {
    const history = await claimMovedPaneHistorySession({
      worktreeId,
      tab,
      session,
      resolveLaunchScope,
      commitSessionEdit: (edit) => sessions.commitWorkspaceSessionEdit(hostId, edit),
      store: host.store,
      storedSessionId: sessionId,
      wasReplaced: trigger.wasReplaced
    })
    const created = await mobileTerminals().createRuntimeOwnedMobileSessionTerminal(
      worktreeId,
      targetsHost,
      undefined,
      {
        ...pendingTerminalOptions(tab, trigger, agentStartup, history.sessionId),
        onPtySpawnDispatched: () => {
          dispatched = true
        },
        onPtyCreated: paneResume.onPtyCreated,
        // Only resumes from this pane's record show the window banner.
        ...(resumedRecord ? { resumesSleepingRecord: true as const } : {})
      }
    )
    // A worker held across this pane's restart comes back only in the conversation this start resumed.
    recovery().terminalWorkerRestartResume.releaseReplacedPane(paneKey, paneResume.sessionId())
    if (created.tab.ptyId) {
      await history.persistSiblingRestoreBindings()
      if (resumedRecord) {
        void markResumedRecordLive(
          (edit) => sessions.commitWorkspaceSessionEdit(hostId, edit),
          paneKey,
          resumedRecord
        ).catch((err: unknown) => console.warn('[layout] could not mark a resumed pane live', err))
      }
    }
    return created
  } catch (err) {
    paneResume.claim?.settleFailure(dispatched, err)
    if (
      !(automatic && isWorktreeTerminalsSleepingError(err)) &&
      sessionId &&
      parseAppSshPtyId(sessionId)
    ) {
      // Expired SSH reattach clears durable bindings before this headless snapshot necessarily drops the old id.
      tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, { force: true })
    }
    throw err
  }
}

function pendingTerminalOptions(
  tab: RuntimeMobileSessionTerminalTab,
  trigger: PendingTerminalTrigger,
  agentStartup: AgentStartup,
  sessionId: string | undefined
): CreateOptions {
  const { automatic, targetsHost, wslUserAct, launchToken, presentation } = trigger
  return {
    identity: { tabId: tab.parentTabId, leafId: tab.leafId, sessionId },
    cwd: tab.startupCwd,
    command: agentStartup.command,
    env: agentStartup.env,
    startupCommandDelivery: agentStartup.startupCommandDelivery,
    launchConfig: agentStartup.launchConfig,
    ...(launchToken ? { launchToken } : {}),
    ...(presentation ? { presentation } : {}),
    launchAgent: agentStartup.launchAgent ?? tab.launchAgent,
    // Restore admission must authorize resumes too.
    ...('resumeProviderSession' in agentStartup
      ? {
          resumeProviderSession: agentStartup.resumeProviderSession,
          resumeOrigin: 'saved' as const,
          spawnIntent: automatic ? 'automatic-restore' : 'user-resume'
        }
      : {}),
    launchRuntime: agentStartup.launchRuntime,
    targetGroupId: trigger.targetGroupId,
    ...(wslUserAct ? { wslUserAct } : {}),
    ...(automatic ? { refuseSleptWorktree: true } : {}),
    ...(!targetsHost ? { surfaceOwner: false as const } : {}),
    reopensPane: true
  }
}
