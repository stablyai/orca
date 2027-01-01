import { UnknownResumeCopyError } from '#shared/agent-launch/choices/resume-launch-recipe'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { ProviderSessionHolders } from './provider-session-holders'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type {
  AgentSessionResumeClaims,
  AgentSessionResumeClaim,
  ResumedAgentSession
} from './agent-session-resume-claims'
import { findPaneSleepingRecord } from './pane-sleeping-record'
import {
  endedByUser,
  refusesPaneResume
} from '../../../agent-hooks/server/panes/pane-agent-identity'
import { hookRowPaneResumeRecord, isPaneLocalHookRow } from './hook-row-pane-resume-record'
import {
  paneResumeHintRecord,
  type PaneResumeHint
} from '#shared/agent-session/lifecycle/resume/pane-resume-hint'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  isPaneSleepRecord,
  type ResumableTuiAgent,
  type SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TerminalAgentWakeResult } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { PreKillPaneResume } from '../../terminal/recovery/restored-pane-start'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { MobileTerminalResumeCommand } from '../../terminal/launch/mobile-terminal-startup'
import { claimSleepRecordForPane, isUnclaimedRunningSleepRecord } from './sleep-record-pane-claim'

/** A pane's resume launch, holding the conversation until the pane's spawn binds or releases it. */
export type PaneResumeStartup = MobileTerminalResumeCommand & {
  resumeClaim: AgentSessionResumeClaim
}
export type PaneSleepWakeDecision = { agent: ResumableTuiAgent; result: TerminalAgentWakeResult }
export type PaneStartupResolution = {
  startup: PaneResumeStartup | Record<string, never> | undefined
  sleepWake?: PaneSleepWakeDecision
}

export type PaneOwnedResumeHost = {
  getSession(worktreeId: string): WorkspaceSessionState | null
  /** The hook store's rows for the pane, resume-only ones included. */
  getPaneRows(paneKey: string): AgentStatusIpcPayload[]
  readPaneAgentIdentity(
    paneKey: string,
    record: SleepingAgentSessionRecord | null
  ): Parameters<typeof refusesPaneResume>[0]
  mainHoldsSleptPane(worktreeId: string, paneKey: string): boolean
  resolveLaunchScope(selector: string): Promise<TerminalWorkspaceLaunchScope>
  resolveResumeCommand(
    workspace: TerminalWorkspaceLaunchScope,
    record: SleepingAgentSessionRecord
  ): MobileTerminalResumeCommand | null
  /** Commits edits to the session file that holds the workspace now. */
  sessionEditsOf(worktreeId: string): Parameters<typeof claimSleepRecordForPane>[0]
}

function wakeResolution(
  startup: PaneStartupResolution['startup'],
  sleep: SleepingAgentSessionRecord | null,
  result: TerminalAgentWakeResult,
  reboot?: ResumedAgentSession,
  worktreeSleepOnly = false
): PaneStartupResolution {
  const eligible =
    !reboot &&
    sleep &&
    (worktreeSleepOnly ? sleep.origin === 'worktree-sleep' : isPaneSleepRecord(sleep))
  return eligible ? { startup, sleepWake: { agent: sleep.agent, result } } : { startup }
}

/** Whether and how a pane restarts with the conversation it last ran. */
export class PaneOwnedResume {
  constructor(
    private readonly host: PaneOwnedResumeHost,
    private readonly claims: AgentSessionResumeClaims,
    private readonly holders: ProviderSessionHolders
  ) {}

  /** Automatic activation must not respawn deliberately slept/hibernated panes. pending-handle alone cannot prove parking; explicit tab open remains a wake gesture. */
  isDeliberatelyParkedPane(worktreeId: string, tab: RuntimeMobileSessionTerminalTab): boolean {
    // Only worktree-sleep proves deliberate takedown; live/quit captures still need reconnect replacement (#11542).
    return this.recordOf(worktreeId, tab)?.origin === 'worktree-sleep'
  }

  /** Whether main resumes this record into its pane. */
  ownsRecord(record: SleepingAgentSessionRecord): boolean {
    // Originless legacy records (#29303) are the window's to clean up, unless main holds their pane.
    return (
      record.origin === 'live' ||
      record.origin === 'quit' ||
      record.origin === 'worktree-sleep' ||
      (record.origin === undefined &&
        this.host.mainHoldsSleptPane(record.worktreeId, record.paneKey))
    )
  }

  /**
   * The pane's resume launch: undefined when it owns no record, `{}` (plain shell, record kept)
   * when a stored record cannot be resumed here or another resume took it. A record read from the
   * hook store is no promise to keep: its vetoes give undefined, so the tab's agent launches fresh.
   */
  async resolveStartup(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    clientHint?: PaneResumeHint,
    reboot?: ResumedAgentSession,
    preKillResume?: PreKillPaneResume
  ): Promise<PaneStartupResolution> {
    const stored = this.recordOf(worktreeId, tab)
    const stablePaneKey = makePaneKey(tab.parentTabId, tab.leafId)
    const identity = this.host.readPaneAgentIdentity(stablePaneKey, stored)
    if (refusesPaneResume(identity) || (preKillResume && 'refused' in preKillResume)) {
      return wakeResolution(
        {},
        stored,
        endedByUser(identity) ? 'shell_agent_ended' : 'shell_other',
        reboot,
        true
      )
    }
    const captured = preKillResume && !('refused' in preKillResume) ? preKillResume : undefined
    const liveRows = this.host.getPaneRows(stablePaneKey)
    const hasLiveSessionRow = liveRows.some(
      (candidate) =>
        !candidate.paneSleep &&
        candidate.providerSession !== undefined &&
        isPaneLocalHookRow(candidate, worktreeId)
    )
    const rows = hasLiveSessionRow ? liveRows : (captured?.rows ?? liveRows)
    const fromHookRows = stored
      ? null
      : // Resume the hook store's conversation, never replay the pane's original launch.
        hookRowPaneResumeRecord({
          rows,
          worktreeId,
          tab: this.host
            .getSession(worktreeId)
            ?.tabsByWorktree?.[worktreeId]?.find((candidate) => candidate.id === tab.parentTabId),
          ...(captured?.launchConfig ? { matchedLaunchConfig: captured.launchConfig } : {})
        })
    // Why last, and only with no provider row at all: a host that lost its own state (#9827) still
    // resumes what the opening client saved, but any row it holds (relayed, ineligible) outranks it.
    const fromHint =
      !stored && !fromHookRows && clientHint && !rows.some((row) => row.providerSession)
        ? paneResumeHintRecord(
            clientHint,
            { paneKey: stablePaneKey, tabId: tab.parentTabId, worktreeId },
            Date.now()
          )
        : null
    const record = stored ? (this.ownsRecord(stored) ? stored : null) : (fromHookRows ?? fromHint)
    if (
      reboot &&
      (!record ||
        record.origin === 'worktree-sleep' ||
        record.restoreOnTabOpenOnly ||
        record.agent !== reboot.agent ||
        !agentProviderSessionsEqual(record.agent, record.providerSession, reboot.providerSession))
    ) {
      return { startup: undefined }
    }
    if (!record) {
      return { startup: undefined }
    }
    const sleep = record === stored ? record : null
    const vetoed = stored ? {} : undefined
    // Records are unspent here; exclude aliases to prevent duplicate transcript writers.
    const records = this.host.getSession(worktreeId)?.sleepingAgentSessionsByPaneKey
    const aliasSet = new Set(this.findRecord(worktreeId, tab)?.aliases ?? [])
    const sharedWithAnotherPane = Object.entries(records ?? {}).some(
      ([paneKey, other]) =>
        other !== record &&
        !aliasSet.has(paneKey) &&
        other.agent === record.agent &&
        agentProviderSessionsEqual(record.agent, other.providerSession, record.providerSession)
    )
    // Claim before awaits so holder checks decide for this request.
    const resumeClaim = sharedWithAnotherPane ? null : this.claims.claim(record, stablePaneKey)
    if (!resumeClaim) {
      return wakeResolution(vetoed, sleep, 'shell_other', reboot)
    }
    // Unresumable here (including a WSL host's Windows-only CLI) restores a plain shell.
    const resume = await this.prepare(
      worktreeId,
      stablePaneKey,
      record,
      record === fromHookRows,
      captured?.rows
    ).catch((error: unknown) => {
      if (error instanceof UnknownResumeCopyError) {
        resumeClaim.settleFailure(false)
        throw error
      }
      return null
    })
    if (!resume) {
      resumeClaim.settleFailure(false)
      return wakeResolution(vetoed, sleep, 'shell_other', reboot)
    }
    return wakeResolution({ ...resume, resumeClaim }, sleep, 'resumed', reboot)
  }

  claimSleepRecord(worktreeId: string, record: SleepingAgentSessionRecord): Promise<boolean> {
    return claimSleepRecordForPane(this.host.sessionEditsOf(worktreeId), record)
  }

  private async prepare(
    worktreeId: string,
    stablePaneKey: string,
    record: SleepingAgentSessionRecord,
    fromHookRows: boolean,
    preKillRows?: readonly AgentStatusIpcPayload[]
  ): Promise<MobileTerminalResumeCommand | null> {
    if (
      (await this.holders.isLiveInAnotherPane(record, stablePaneKey, record.paneKey)) ||
      this.paneNamesAnotherSession(stablePaneKey, record, fromHookRows, preKillRows)
    ) {
      return null
    }
    const workspace = await this.host.resolveLaunchScope(`id:${worktreeId}`)
    const resume = this.host.resolveResumeCommand(workspace, record)
    if (!resume) {
      return null
    }
    if (
      isUnclaimedRunningSleepRecord(record) &&
      !(await this.claimSleepRecord(worktreeId, record))
    ) {
      return null
    }
    return resume
  }

  /** The pane moved on to another conversation after the record was saved; the hook store is authoritative. */
  private paneNamesAnotherSession(
    stablePaneKey: string,
    record: SleepingAgentSessionRecord,
    fromHookRows: boolean,
    preKillRows?: readonly AgentStatusIpcPayload[]
  ): boolean {
    const rowsNameAnother = (rows: readonly AgentStatusIpcPayload[]): boolean =>
      rows.some(
        (row) =>
          row.providerSession !== undefined &&
          // Judge a hook-read record by the rows it was read from.
          (!fromHookRows || isPaneLocalHookRow(row, record.worktreeId)) &&
          !agentProviderSessionsEqual(record.agent, row.providerSession, record.providerSession)
      )
    return (
      rowsNameAnother(this.host.getPaneRows(stablePaneKey)) ||
      (preKillRows !== undefined && rowsNameAnother(preKillRows)) ||
      (record.paneKey !== stablePaneKey && rowsNameAnother(this.host.getPaneRows(record.paneKey)))
    )
  }

  private recordOf(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab
  ): SleepingAgentSessionRecord | null {
    return this.findRecord(worktreeId, tab)?.record ?? null
  }

  private findRecord(worktreeId: string, tab: RuntimeMobileSessionTerminalTab) {
    return findPaneSleepingRecord(this.host.getSession(worktreeId), worktreeId, tab)
  }
}
