// Share recorded-session ownership checks and in-flight claims between pane reopen and targeted resume.

import { findPaneSleepingRecord } from './pane-sleeping-record'
import { refusesPaneResume } from '../../../agent-hooks/server/pane-agent-identity'
import { hookRowPaneResumeRecord, isPaneLocalHookRow } from './hook-row-pane-resume-record'
import {
  paneResumeHintRecord,
  type PaneResumeHint
} from '../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import {
  isEquivalentPaneKey,
  makePaneKey
} from '../../../../shared/workspace-layout/stable-pane-id'
import { paneHoldsSession } from '../../terminal/surface/main-terminal-surfaces'
import { OrcaRuntimeWithApplyMobileSessionTabNavigation } from './apply-mobile-session-tab-navigation'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { PreKillPaneResume } from '../../terminal/recovery/restored-pane-start'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { MobileTerminalResumeCommand } from '../../terminal/launch/mobile-terminal-startup'
import type { OrcaRuntimeWithCreateMobileSessionTerminal as MobileTerminalStartup } from '../../terminal/launch/mobile-terminal-create'
import type { OrcaRuntimeWithMarkPtyLivenessUnverifiable as PtyExitFloor } from '../../terminal/layout/terminal-input-floor'
import type { OrcaRuntimeWithStopTerminalsForWorktree as SessionEditHost } from '../../terminal/stop/worktree-terminal-stop'
import { claimSleepRecordForPane, isUnclaimedRunningSleepRecord } from './sleep-record-pane-claim'
import {
  AgentSessionResumeClaims,
  type AgentSessionResumeClaim,
  paneRowNamesSessionSince,
  type AgentSessionResumeHold,
  type ResumedAgentSession
} from './agent-session-resume-claims'

/** A pane's resume launch, holding the conversation until the pane's spawn binds or releases it. */
export type PaneResumeStartup = MobileTerminalResumeCommand & {
  resumeClaim: AgentSessionResumeClaim
}
export abstract class OrcaRuntimeWithAgentSessionResumeOwnership extends OrcaRuntimeWithApplyMobileSessionTabNavigation {
  protected abstract resolveMobileSessionResumeCommand(
    ...args: Parameters<MobileTerminalStartup['resolveMobileSessionResumeCommand']>
  ): ReturnType<MobileTerminalStartup['resolveMobileSessionResumeCommand']>
  protected abstract commitWorkspaceSessionEdit(
    ...args: Parameters<SessionEditHost['commitWorkspaceSessionEdit']>
  ): ReturnType<SessionEditHost['commitWorkspaceSessionEdit']>
  abstract subscribeToPtyExit(
    ...args: Parameters<PtyExitFloor['subscribeToPtyExit']>
  ): ReturnType<PtyExitFloor['subscribeToPtyExit']>

  protected readonly agentSessionResumeClaims = new AgentSessionResumeClaims({
    reported: (hold) => this.hookStoreReportsResumeHold(hold),
    watchExit: (ptyId, onExit) => this.subscribeToPtyExit(ptyId, onExit),
    watchReports: (onChange) =>
      this.subscribeAgentProviderSessionChangesFn?.(onChange) ?? (() => {})
  })

  /** Automatic activation must not respawn deliberately slept/hibernated panes. pending-handle alone cannot prove parking; explicit tab open remains a wake gesture. */
  protected isDeliberatelyParkedPane(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab
  ): boolean {
    // Only worktree-sleep proves deliberate takedown; live/quit captures still need reconnect replacement (#11542).
    return this.getPaneSleepingAgentRecord(worktreeId, tab)?.origin === 'worktree-sleep'
  }

  /** Whether main resumes this record into its pane. */
  protected isPaneOwnedResumeRecord(record: SleepingAgentSessionRecord): boolean {
    // Originless legacy records (#29303) are the window's to clean up, unless main holds their pane.
    return (
      record.origin === 'live' ||
      record.origin === 'quit' ||
      record.origin === 'worktree-sleep' ||
      (record.origin === undefined && this.mainHoldsSleptPane(record.worktreeId, record.paneKey))
    )
  }

  /**
   * The pane's resume launch: undefined when it owns no record, `{}` (plain shell, record kept)
   * when a stored record cannot be resumed here or another resume took it. A record read from the
   * hook store is no promise to keep: its vetoes give undefined, so the tab's agent launches fresh.
   */
  protected async resolvePaneOwnedResumeStartup(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    clientHint?: PaneResumeHint,
    reboot?: ResumedAgentSession,
    preKillResume?: PreKillPaneResume
  ): Promise<PaneResumeStartup | Record<string, never> | undefined> {
    const stored = this.getPaneSleepingAgentRecord(worktreeId, tab)
    const stablePaneKey = makePaneKey(tab.parentTabId, tab.leafId)
    const identity = this.readPaneAgentIdentity(stablePaneKey, stored)
    if (refusesPaneResume(identity) || (preKillResume && 'refused' in preKillResume)) {
      return {}
    }
    const captured = preKillResume && !('refused' in preKillResume) ? preKillResume : undefined
    const liveRows = this.getAgentProviderSessionRowsForPaneFn?.(stablePaneKey) ?? []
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
          tab: this.getWorkspaceSessionForWorktree(worktreeId)?.tabsByWorktree?.[worktreeId]?.find(
            (candidate) => candidate.id === tab.parentTabId
          ),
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
    const record = stored
      ? this.isPaneOwnedResumeRecord(stored)
        ? stored
        : null
      : (fromHookRows ?? fromHint)
    if (
      reboot &&
      (!record ||
        record.origin === 'worktree-sleep' ||
        record.restoreOnTabOpenOnly ||
        record.agent !== reboot.agent ||
        !agentProviderSessionsEqual(record.agent, record.providerSession, reboot.providerSession))
    ) {
      return undefined
    }
    if (!record) {
      return undefined
    }
    const vetoed = stored ? {} : undefined
    // Records are unspent here; exclude aliases to prevent duplicate transcript writers.
    const records = this.getWorkspaceSessionForWorktree(worktreeId)?.sleepingAgentSessionsByPaneKey
    const aliasSet = new Set(this.findPaneSleepingAgentRecord(worktreeId, tab)?.aliases ?? [])
    const sharedWithAnotherPane = Object.entries(records ?? {}).some(
      ([paneKey, other]) =>
        other !== record &&
        !aliasSet.has(paneKey) &&
        other.agent === record.agent &&
        agentProviderSessionsEqual(record.agent, other.providerSession, record.providerSession)
    )
    // Claim before awaits so holder checks decide for this request.
    const resumeClaim = sharedWithAnotherPane
      ? null
      : this.agentSessionResumeClaims.claim(record, stablePaneKey)
    if (!resumeClaim) {
      return vetoed
    }
    // Unresumable here (including a WSL host's Windows-only CLI) restores a plain shell.
    const resume = await this.preparePaneOwnedResume(
      worktreeId,
      stablePaneKey,
      record,
      record === fromHookRows,
      captured?.rows
    ).catch(() => null)
    if (!resume) {
      resumeClaim.settleFailure(false)
      return vetoed
    }
    return { ...resume, resumeClaim }
  }

  private async preparePaneOwnedResume(
    worktreeId: string,
    stablePaneKey: string,
    record: SleepingAgentSessionRecord,
    fromHookRows: boolean,
    preKillRows?: readonly AgentStatusIpcPayload[]
  ): Promise<MobileTerminalResumeCommand | null> {
    if (
      (await this.isProviderSessionLiveInAnotherPane(record, stablePaneKey, record.paneKey)) ||
      this.hookStoreNamesAnotherSessionForPane(stablePaneKey, record, fromHookRows, preKillRows)
    ) {
      return null
    }
    const workspace = await this.resolveTerminalWorkspaceLaunchScope(`id:${worktreeId}`)
    const resume = this.resolveMobileSessionResumeCommand(workspace, record)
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

  protected claimSleepRecord(
    worktreeId: string,
    record: SleepingAgentSessionRecord
  ): Promise<boolean> {
    const hostId = this.getWorkspaceSessionHostIdForWorktree(worktreeId)
    return claimSleepRecordForPane((edit) => this.commitWorkspaceSessionEdit(hostId, edit), record)
  }

  /** The hook store names the held session in its pane, from a row since the claim. */
  private hookStoreReportsResumeHold(hold: AgentSessionResumeHold): boolean {
    // Why since the claim: the pane's earlier agent may have named the same session.
    return paneRowNamesSessionSince(this, hold, hold.paneKey, hold.claimedAt)
  }

  private readonly paneIdsByListing = new WeakMap<object, Map<string, string[]>>()

  /** The host's hook store places this conversation in a pane other than `ownPaneKey`, not proven exited. */
  protected async isProviderSessionLiveInAnotherPane(
    session: ResumedAgentSession,
    ownPaneKey: string | null,
    legacyOwnPaneKey?: string | null,
    listing?: object
  ): Promise<boolean> {
    const holderPaneKeys = this.providerSessionHolderPaneKeys(
      session,
      ownPaneKey,
      legacyOwnPaneKey,
      listing
    )
    if (holderPaneKeys.length === 0) {
      return false
    }
    // Agents can exit while shells live; proven hook exit releases the hold.
    const verdicts = await Promise.all(
      holderPaneKeys.map((paneKey) =>
        this.checkHookAgentPresenceFn
          ? this.checkHookAgentPresenceFn(paneKey, 0).catch(() => null)
          : Promise.resolve(null)
      )
    )
    return verdicts.some((verdict) => verdict !== 'exited')
  }

  /** True once another pane newly holds this conversation or renews its row for it, read synchronously. */
  protected providerSessionHolderWatch(
    session: ResumedAgentSession | null,
    ownPaneKey: string | null
  ): () => boolean {
    const startedAt = Date.now()
    const holders = () => (session ? this.providerSessionHolderPaneKeys(session, ownPaneKey) : [])
    const before = new Set(holders())
    const renewed = (key: string) =>
      session !== null && paneRowNamesSessionSince(this, session, key, startedAt)
    return () => holders().some((key) => !before.has(key) || renewed(key))
  }

  /** Panes other than `ownPaneKey` whose hook rows hold this conversation, sampled synchronously. */
  protected providerSessionHolderPaneKeys(
    session: ResumedAgentSession,
    ownPaneKey: string | null,
    legacyOwnPaneKey?: string | null,
    listing?: object
  ): string[] {
    const otherPaneKeys = new Set(
      this.getAgentRowsForProviderSession(session.agent, session.providerSession)
        .filter(
          (row) =>
            !row.paneSleep &&
            (!ownPaneKey || !isEquivalentPaneKey(row.paneKey, ownPaneKey)) &&
            (!legacyOwnPaneKey || !isEquivalentPaneKey(row.paneKey, legacyOwnPaneKey)) &&
            agentProviderSessionsEqual(session.agent, row.providerSession, session.providerSession)
        )
        .map((row) => row.paneKey)
    )
    if (otherPaneKeys.size === 0) {
      return []
    }
    // Only a listing shares this snapshot. The restart always checks current bindings.
    let panePtyIdsByPaneKey = listing && this.paneIdsByListing.get(listing)
    if (!panePtyIdsByPaneKey) {
      const paneOfPty = this.captureTerminalPaneReader()
      panePtyIdsByPaneKey = new Map<string, string[]>()
      for (const pty of this.ptysById.values()) {
        const key = paneOfPty(pty).paneKey
        if (key !== null && (listing || otherPaneKeys.has(key))) {
          const ids = panePtyIdsByPaneKey.get(key) ?? []
          ids.push(pty.ptyId)
          panePtyIdsByPaneKey.set(key, ids)
        }
      }
      if (listing) {
        this.paneIdsByListing.set(listing, panePtyIdsByPaneKey)
      }
    }
    // Only proven exit releases holders; dropped relays or unhydrated PTYs may still write the transcript.
    return [...otherPaneKeys].filter((paneKey) =>
      paneHoldsSession(this, paneKey, panePtyIdsByPaneKey.get(paneKey) ?? [], (ptyId) =>
        this.isPtyKnownExited(ptyId)
      )
    )
  }

  /** The pane moved on to another conversation after the record was saved; the hook store is authoritative. */
  private hookStoreNamesAnotherSessionForPane(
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
      rowsNameAnother(this.getAgentProviderSessionRowsForPaneFn?.(stablePaneKey) ?? []) ||
      (preKillRows !== undefined && rowsNameAnother(preKillRows)) ||
      (record.paneKey !== stablePaneKey &&
        rowsNameAnother(this.getAgentProviderSessionRowsForPaneFn?.(record.paneKey) ?? []))
    )
  }

  private getPaneSleepingAgentRecord(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab
  ): SleepingAgentSessionRecord | null {
    return this.findPaneSleepingAgentRecord(worktreeId, tab)?.record ?? null
  }

  private findPaneSleepingAgentRecord(worktreeId: string, tab: RuntimeMobileSessionTerminalTab) {
    return findPaneSleepingRecord(this.getWorkspaceSessionForWorktree(worktreeId), worktreeId, tab)
  }
}
