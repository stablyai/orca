import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { storedPaneBindingIn } from '../../session-lifecycle/projection/stored-pane-binding'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { ResumeCommandScope } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import type { MailboxDeliveryHold } from '../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import type { SleptMailRecord } from '../../orchestration/mailbox/routing/mail-wake-obligation'
import { isNewWorkPaused } from '#shared/settings/new-work-pause'
import { readSleepingMailHold } from '../../orchestration/mailbox/routing/sleeping-mail-hold'
import type { SleepingMailScope } from '../../orchestration/mailbox/routing/sleeping-mail-passes'
import {
  createSleptAgentControls,
  type SleptAgentControls
} from '../../orchestration/mailbox/routing/slept-agent-controls'
import type { SleptAgentPanes } from '../../orchestration/mailbox/routing/slept-agent-panes'
import type { SleptAgentWakes } from '../../orchestration/mailbox/routing/slept-agent-wakes'
import type { AgentSessionResumeClaims } from '../../session-lifecycle/projection/agent-session-resume-claims'
import type { PaneMoveResumeRecords } from '../../session-lifecycle/projection/pane-move-resume-record'
import type { PaneOwnedResume } from '../../session-lifecycle/projection/pane-owned-resume'
import type { ProviderSessionHolders } from '../../session-lifecycle/projection/provider-session-holders'
import { createSessionResumeControls } from '../../session-lifecycle/session-resume-controls'
import { SleptWorkspaces } from '../../session-lifecycle/slept-workspaces'
import type { RestoredPane } from '../../terminal/recovery/restored-pane-start'
import { readShutdownReconnectFacts } from '../../terminal/recovery/runtime-shutdown-reconnect-facts'
import type { ShutdownReconnectFacts } from '../../terminal/recovery/shutdown-reconnect-facts'
import type { AgentResumeRecords } from '../../terminal/stop/agent-resume-records'
import type { QuitResumeCapture } from '../../terminal/stop/quit-resume-capture'
import { createResumeRecordControls } from '../../terminal/stop/resume-record-controls'
import type { WorktreeSleepResumeCapturer } from '../../terminal/stop/worktree-sleep-resume-capture'
import type { AgentResume, AgentResumeDeps } from './agent-resume-contract'
import { assertAgentSleepAdmitted } from './agent-sleep-admission'

export class AgentResumePart implements AgentResume {
  readonly sleepResumeRecords: WorktreeSleepResumeCapturer
  readonly agentSessionResumeClaims: AgentSessionResumeClaims
  readonly providerSessionHolders: ProviderSessionHolders
  readonly paneOwnedResume: PaneOwnedResume
  readonly paneMoveResumeRecords: PaneMoveResumeRecords
  readonly sleptAgents: SleptAgentPanes
  readonly sleptAgentWakes: SleptAgentWakes

  private readonly agentResumeRecords: AgentResumeRecords
  private readonly quitResumeCapture: QuitResumeCapture
  private readonly sleptAgentControls: SleptAgentControls
  private readonly sleptWorkspaces: SleptWorkspaces

  constructor(private readonly deps: AgentResumeDeps) {
    const resumeRecords = createResumeRecordControls(deps)
    this.agentResumeRecords = resumeRecords.agentResumeRecords
    this.quitResumeCapture = resumeRecords.quitResumeCapture
    this.sleepResumeRecords = resumeRecords.sleepResumeRecords

    const sessionResumes = createSessionResumeControls(deps, (write) =>
      this.inResumeRecordOrder(write)
    )
    this.agentSessionResumeClaims = sessionResumes.agentSessionResumeClaims
    this.providerSessionHolders = sessionResumes.providerSessionHolders
    this.paneOwnedResume = sessionResumes.paneOwnedResume
    this.paneMoveResumeRecords = sessionResumes.paneMoveResumeRecords

    this.sleptAgentControls = createSleptAgentControls(deps)
    this.sleptAgents = this.sleptAgentControls.sleptAgents
    this.sleptAgentWakes = this.sleptAgentControls.sleptAgentWakes

    this.sleptWorkspaces = new SleptWorkspaces(deps)
  }

  // A launch-only row has no turn to save, but reopening reads the stored record first.
  recordCodexLaunch(
    paneKey: string,
    result: { id: string; incarnationId?: string | null },
    launch: AgentProviderSessionMetadata
  ): void {
    const { records, sessions } = this.deps
    const pane = parsePaneKey(paneKey)
    const pty = records.ptysById.get(result.id)
    if (!pane || !pty || pty.incarnationId !== (result.incarnationId ?? null)) {
      return
    }
    const { worktreeId } = pty
    const host = sessions.sessionHostIdOfTab(worktreeId, pane.tabId)
    this.inResumeRecordOrder(async () => {
      const store = this.deps.host.store
      const session = store?.getWorkspaceSession(host)
      const saved = session?.sleepingAgentSessionsByPaneKey?.[paneKey]
      const incarnation = session?.terminalPtyIncarnationsByPaneKey?.[paneKey]
      if (
        saved?.agent !== 'codex' ||
        saved.paneKey !== paneKey ||
        saved.worktreeId !== worktreeId ||
        saved.connectionId ||
        !saved.providerSession.transcriptPath ||
        saved.providerSession.transcriptPath === launch.transcriptPath ||
        !agentProviderSessionsEqual('codex', saved.providerSession, launch) ||
        (incarnation && incarnation !== pty.incarnationId) ||
        storedPaneBindingIn(session, { ...pane, worktreeId }) !== result.id
      ) {
        return
      }
      const providerSession = { ...saved.providerSession, transcriptPath: launch.transcriptPath }
      store?.parts.sessionSnapshots.editSleepingAgentSession(
        paneKey,
        () => ({ ...saved, providerSession }),
        host
      )
    }).catch((error) => console.warn('[runtime] could not save Codex launch path', error))
  }

  recordHookStatusResume(row: AgentStatusIpcPayload): void {
    this.agentResumeRecords.recordStatus(row)
  }

  forgetHookStatusResume(clear: AgentStatusClearIpcPayload): void {
    this.agentResumeRecords.forgetStatus(clear)
  }

  inResumeRecordOrder<T>(write: () => Promise<T>): Promise<T> {
    return this.agentResumeRecords.inOrder(write)
  }

  readSavedResumeSource(
    ...args: Parameters<AgentResumeRecords['readSaved']>
  ): ReturnType<AgentResumeRecords['readSaved']> {
    return this.agentResumeRecords.readSaved(...args)
  }

  retireExitedPaneResume(
    ...args: Parameters<AgentResumeRecords['retireExited']>
  ): ReturnType<AgentResumeRecords['retireExited']> {
    return this.agentResumeRecords.retireExited(...args)
  }

  forgetRefusedSavedResume(
    ...args: Parameters<AgentResumeRecords['forgetRefused']>
  ): ReturnType<AgentResumeRecords['forgetRefused']> {
    return this.agentResumeRecords.forgetRefused(...args)
  }

  quitResumeRecordsFor(
    ...args: Parameters<QuitResumeCapture['recordsFor']>
  ): ReturnType<QuitResumeCapture['recordsFor']> {
    return this.quitResumeCapture.recordsFor(...args)
  }

  shutdownReconnectFactsFor(
    session: WorkspaceSessionState,
    partition: ExecutionHostId
  ): ShutdownReconnectFacts {
    const { host, records, ptyHost } = this.deps
    return readShutdownReconnectFacts(
      {
        store: host.store,
        getPty: (ptyId) => records.ptysById.get(ptyId),
        isPtyKnownExited: (ptyId) => ptyHost.isPtyKnownExited(ptyId)
      },
      session,
      partition
    )
  }

  resolveTerminalResumeScopeForHandle(handle: string): ResumeCommandScope | undefined {
    return this.deps.records.terminalResumeScopes.forHandle(handle)
  }

  resolveTerminalResumeScopeByPtyId(
    ptyId: string,
    trustedCwd?: string | null
  ): ResumeCommandScope | undefined {
    return this.deps.records.terminalResumeScopes.byPtyId(ptyId, trustedCwd)
  }

  wakeRecordsForWorktree(worktreeId: string): SleepingAgentSessionRecord[] {
    return this.sleptWorkspaces.recordsFor(worktreeId)
  }

  resumeSleptWorkspaceAgents(worktreeId: string): Promise<void> {
    return this.sleptWorkspaces.resumeAgents(worktreeId)
  }

  wakeWindowHibernatedAgents(worktreeId: string): void {
    this.sleptWorkspaces.wakeWindowAgents(worktreeId)
  }

  queueSleepingAgentWake(worktreeId: string): Promise<void> {
    return this.sleptWorkspaces.queueWake(worktreeId)
  }

  resumeSleptPane(pane: RestoredPane, automatic?: boolean): Promise<boolean | 'removing'> {
    return this.sleptWorkspaces.resumePane(pane, automatic)
  }

  retireStrandedSleepRecords(worktreeId: string, paneKeys: readonly string[]): Promise<void> {
    return this.sleptWorkspaces.retireStrandedRecords(worktreeId, paneKeys)
  }

  wakeSleptAgentHandle(
    handle: string,
    bounds: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<string> | null {
    return this.sleptAgentWakes.wake(handle, bounds)
  }

  sleptAgentHandleForPane(paneKey: string | null | undefined): string | null {
    return this.sleptAgents.handleForPane(paneKey)
  }

  assertAgentSleepAdmitted(ptyId: string): void {
    assertAgentSleepAdmitted(this.deps, ptyId)
  }

  sleepingMailRecord(paneKey: string): SleptMailRecord | null {
    return this.sleptAgentControls.sleepingMail.record(paneKey)
  }

  owesAnySleepingMail(): boolean {
    return this.sleptAgentControls.sleepingMail.owesAny()
  }

  publishSleepingMail(scope?: SleepingMailScope): void {
    this.sleptAgentControls.sleepingMail.publish(scope)
  }

  requestSleptMailboxWake(mailbox: string, reservedTypes?: ReadonlySet<string>): void {
    this.sleptAgentControls.sleepingMail.request(mailbox, reservedTypes)
  }

  retrySleptMailboxWakes(paneKey?: string, hostEdge?: boolean | string): void {
    this.sleptAgentControls.sleepingMail.retry(paneKey, hostEdge)
  }

  resendSleepingMailWorktrees(): void {
    this.sleptAgentControls.sleepingMail.heldWorktrees.resend()
  }

  readSleepingMailHold(mailbox: string): Promise<MailboxDeliveryHold | null> {
    // Read before any other hold, for a send's receipt and for `--delivery immediate`.
    if (isNewWorkPaused(this.deps.host.store?.getSettings?.())) {
      return Promise.resolve({ kind: 'host-paused' })
    }
    const { sleepingMail, mailWakeLaunches, paneRecords } = this.sleptAgentControls
    return readSleepingMailHold(mailbox, sleepingMail, mailWakeLaunches, (record) => {
      // By the record's host and id, so a receipt reads one catalog row.
      const hostId = normalizeExecutionHostId(paneRecords.index.hostOf(record.paneKey))
      return hostId
        ? this.deps.catalog.resolvedWorktrees.lookup(hostId, record.worktreeId)?.displayName
        : undefined
    })
  }
}
