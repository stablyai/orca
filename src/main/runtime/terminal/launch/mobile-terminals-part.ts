import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeApi } from '../../parts/part-api'
import type { WorkspaceAgentSessionResume } from '../../session-lifecycle/projection/resume-agent-session-in-workspace'
import { storedPaneResumeRecordIn } from '../../session-lifecycle/projection/stored-pane-binding'
import type { PaneStartFact } from '../surface/pane-start-statuses'
import {
  createMobileTerminalControls,
  type MobileTerminalControls
} from './mobile-terminal-controls'
import type { MobileTerminalCreates } from './mobile-terminal-creates'
import type {
  MOBILE_TERMINALS_API,
  MobileTerminals,
  MobileTerminalsDeps
} from './mobile-terminals-contract'
import type { OwnedMobileTerminals } from './owned-mobile-terminals'

export class MobileTerminalsPart
  implements MobileTerminals, RuntimeApi<typeof MOBILE_TERMINALS_API>
{
  private readonly controls: MobileTerminalControls

  constructor(private readonly deps: MobileTerminalsDeps) {
    this.controls = createMobileTerminalControls(deps)
  }

  createMobileSessionTerminal(
    ...args: Parameters<MobileTerminalCreates['create']>
  ): ReturnType<MobileTerminalCreates['create']> {
    return this.controls.mobileTerminalCreates.create(...args)
  }

  createRuntimeOwnedMobileSessionTerminal(
    ...args: Parameters<OwnedMobileTerminals['create']>
  ): ReturnType<OwnedMobileTerminals['create']> {
    return this.controls.ownedMobileTerminals.create(...args)
  }

  resumeAgentSessionInWorkspace(
    ...args: Parameters<WorkspaceAgentSessionResume['resume']>
  ): ReturnType<WorkspaceAgentSessionResume['resume']> {
    return this.controls.workspaceAgentSessionResume.resume(...args)
  }

  /** What a view's attach finds once any start of the pane settled. */
  async settledPaneForAttach(pane: { worktreeId: string; tabId: string; leafId: string }): Promise<{
    ptyId: string | null | undefined
    consumed: boolean
    /** It keeps a sleep or resume record: with no live terminal, it wakes on view. */
    resumable: boolean
    start: PaneStartFact | null
  }> {
    const { restoredPanes, records, sessions } = this.deps
    const found = await restoredPanes.settledPaneStart(pane)
    const session = sessions.getWorkspaceSessionForWorktree(pane.worktreeId)
    return {
      ...found,
      resumable: storedPaneResumeRecordIn(session, pane),
      start: records.paneStarts.startStatuses.peekBoundTo(
        `${pane.tabId}:${pane.leafId}`,
        found.ptyId ?? undefined
      )
    }
  }

  ensureSurfaceForWindowTab(
    worktreeId: string,
    tabId: string
  ): RuntimeMobileSessionCreateTerminalResult | null {
    return this.deps.tabs.mobileTerminalSurfaces.publishPending(worktreeId, tabId)
  }
}
