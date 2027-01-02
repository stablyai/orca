import { DataAccountError } from '#shared/agent-launch/environment/managed-data-account-resume'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata,
  type SleepingAgentLaunchConfig,
  type SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  getConnectionExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { MobileTerminals } from '../../terminal/launch/mobile-terminals-contract'
import { deterministicAgentSessionUuid } from '../../terminal/launch/runtime-agent-launch-resolution'
import { isUnclaimedRunningSleepRecord } from './sleep-record-pane-claim'
import type { AgentSessionResumeClaims, ResumedAgentSession } from './agent-session-resume-claims'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { RuntimeMobileTerminalCommands } from '../../terminal/launch/mobile-terminal-startup'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import {
  CheckoutIdentityChangedError,
  verifyCheckoutIdentity,
  type ExpectedCheckoutIdentity
} from '../../orchestration/workers/checkout-identity'
import { WslHostWindowsOnlyAgentError } from '../../terminal/launch/wsl-host-agent-terminal-launch'

type AgentSessionResumeRefusal =
  | 'window_owns_wake'
  | 'held_elsewhere'
  | 'no_resume_command'
  | 'checkout_identity_changed'
  | 'aborted'
  | 'create_failed'
  | 'windows_only_cli'

type AgentSessionResumeResult =
  | { ok: true; handle: string; paneKey: string; ptyId: string; startupPromptCarried?: true }
  | { ok: false; reason: Exclude<AgentSessionResumeRefusal, 'windows_only_cli'>; message?: string }
  /** A WSL host found only a Windows copy of the agent CLI; message says how to fix it. */
  | { ok: false; reason: 'windows_only_cli'; message: string }

type CreateTerminal = MobileTerminals['createRuntimeOwnedMobileSessionTerminal']

type WorkspaceAgentSessionResumeHost = {
  readonly claims: Pick<AgentSessionResumeClaims, 'claim'>
  /** Resolved as an act of the user's, who asked for the resume. */
  resolveLaunchScope(
    worktreeSelector: string,
    options?: { materializePushTarget?: boolean }
  ): Promise<TerminalWorkspaceLaunchScope>
  isLiveInAnotherPane(session: ResumedAgentSession, paneKey: string): Promise<boolean>
  getSession(worktreeId: string): WorkspaceSessionState | null | undefined
  isPaneOwnedRecord(record: SleepingAgentSessionRecord): boolean
  resolveResumeCommand: RuntimeMobileTerminalCommands['resolveResume']
  claimSleepRecord(worktreeId: string, record: SleepingAgentSessionRecord): Promise<boolean>
  createTerminal(
    worktreeId: string,
    launch: Parameters<CreateTerminal>[3]
  ): ReturnType<CreateTerminal>
}

/** Resumes a recorded agent conversation in a new pane of a workspace. */
export class WorkspaceAgentSessionResume {
  constructor(private readonly host: WorkspaceAgentSessionResumeHost) {}

  /** Resume the recorded conversation into a fresh bound pane or refuse; never substitute a plain shell or fresh agent. */
  async resume(
    worktreeId: string,
    request: {
      agent: TuiAgent
      providerSession: AgentProviderSessionMetadata
      /** The execution host whose hook row reported the session. */
      captureHostId: ExecutionHostId
      /** Names the new pane, so a retry of one request reconciles the pane it may have started. */
      mutationId: string
      /** The caller's recipe, or null when it has none; omitted, the conversation's own pane record supplies it. */
      launchConfig?: SleepingAgentLaunchConfig | null
      /** Explicit launch model/effort to apply on resume (e.g. worker follow-up). */
      launchPreferences?: AgentLaunchPreferences
      /** Refuse before spawning if the resolved checkout no longer matches this durable identity. */
      expectedCheckout?: ExpectedCheckoutIdentity
      workerDispatchId?: string
      signal?: AbortSignal
    }
  ): Promise<AgentSessionResumeResult> {
    const providerSession = normalizeAgentProviderSession(request.providerSession)
    if (!providerSession) {
      return { ok: false, reason: 'no_resume_command' }
    }
    const seed = `${worktreeId}\0${request.mutationId}`
    const identity = {
      tabId: deterministicAgentSessionUuid(`agent-session-resume-tab\0${seed}`),
      leafId: deterministicAgentSessionUuid(`agent-session-resume-leaf\0${seed}`)
    }
    const session: ResumedAgentSession = { agent: request.agent, providerSession }
    const claim = this.host.claims.claim(
      session,
      makePaneKey(identity.tabId, identity.leafId),
      seed
    )
    if (!claim) {
      return { ok: false, reason: 'held_elsewhere' }
    }
    let dispatched = false
    let failure: unknown
    const result = await this.resumeClaimed(worktreeId, session, request, {
      identity,
      onPtySpawnDispatched: () => {
        dispatched = true
      },
      onPtyCreated: claim.bind
    }).catch((error: unknown): AgentSessionResumeResult => {
      failure = error
      if (error instanceof CheckoutIdentityChangedError) {
        return { ok: false, reason: 'checkout_identity_changed' }
      }
      return {
        ok: false,
        reason: !dispatched && request.signal?.aborted ? 'aborted' : 'create_failed',
        ...(error instanceof DataAccountError ? { message: error.message } : {})
      }
    })
    if (!result.ok) {
      // CheckoutIdentityChangedError is thrown only before provider spawn, so release the hold.
      claim.settleFailure(dispatched && !(failure instanceof CheckoutIdentityChangedError), failure)
    }
    return result
  }

  private async resumeClaimed(
    worktreeId: string,
    session: ResumedAgentSession,
    request: {
      captureHostId: ExecutionHostId
      mutationId: string
      launchConfig?: SleepingAgentLaunchConfig | null
      launchPreferences?: AgentLaunchPreferences
      expectedCheckout?: ExpectedCheckoutIdentity
      workerDispatchId?: string
      signal?: AbortSignal
    },
    create: {
      identity: { tabId: string; leafId: string }
      onPtySpawnDispatched: () => void
      onPtyCreated: (ptyId: string) => void
    }
  ): Promise<AgentSessionResumeResult> {
    const refuse = (
      reason: Exclude<AgentSessionResumeRefusal, 'windows_only_cli'>
    ): AgentSessionResumeResult => ({
      ok: false,
      reason
    })
    if (request.signal?.aborted) {
      return refuse('aborted')
    }
    let workspace
    try {
      // Pre-check only: push-target materialization runs during createTerminal after final identity checks.
      workspace = await this.host.resolveLaunchScope(`id:${worktreeId}`, {
        materializePushTarget: false
      })
    } catch {
      return refuse('no_resume_command')
    }
    // Provider session ids name transcripts only on their reporting execution host.
    if (getConnectionExecutionHostId(workspace.connectionId) !== request.captureHostId) {
      return refuse('no_resume_command')
    }
    if (
      request.expectedCheckout &&
      verifyCheckoutIdentity({
        recordedInstanceId: request.expectedCheckout.recordedInstanceId,
        recordedCreatedAt: request.expectedCheckout.recordedCreatedAt,
        workspace
      }) !== 'exact'
    ) {
      return refuse('checkout_identity_changed')
    }
    // Retries reconcile this request's pane instead of spawning another.
    const ownPaneKey = makePaneKey(create.identity.tabId, create.identity.leafId)
    if (await this.host.isLiveInAnotherPane(session, ownPaneKey)) {
      return refuse('held_elsewhere')
    }
    const records = Object.values(
      this.host.getSession(worktreeId)?.sleepingAgentSessionsByPaneKey ?? {}
    ).filter(
      (record) =>
        worktreeIdsEqual(record.worktreeId, worktreeId) &&
        record.agent === session.agent &&
        agentProviderSessionsEqual(record.agent, record.providerSession, session.providerSession)
    )
    if (records.some((record) => !this.host.isPaneOwnedRecord(record))) {
      return refuse('window_owns_wake')
    }
    // A session recorded by two panes cannot resume automatically (PaneOwnedResume.resolveStartup).
    if (records.length > 1) {
      return refuse('held_elsewhere')
    }
    const record = records[0]
    let resume
    try {
      resume = this.host.resolveResumeCommand(workspace, {
        ...session,
        workerDispatchId: request.workerDispatchId,
        launchConfig:
          request.launchConfig === undefined
            ? record?.launchConfig
            : (request.launchConfig ?? undefined),
        ...(request.launchPreferences ? { launchPreferences: request.launchPreferences } : {})
      })
    } catch (error) {
      if (error instanceof WslHostWindowsOnlyAgentError) {
        return { ok: false, reason: 'windows_only_cli', message: error.message }
      }
      throw error
    }
    if (!resume) {
      return refuse('no_resume_command')
    }
    // Claim pane ownership before spawn to prevent a second resume writer.
    if (
      record &&
      isUnclaimedRunningSleepRecord(record) &&
      !(await this.host.claimSleepRecord(worktreeId, record))
    ) {
      return refuse('held_elsewhere')
    }
    if (request.signal?.aborted) {
      return refuse('aborted')
    }
    // Runtime-owned create uses the quoting host; a window create may time out while its agent still starts.
    const created = await this.host.createTerminal(worktreeId, {
      // A resume the user asked for (a vault or external-conversation reopen).
      wslUserAct: true,
      command: resume.command,
      env: resume.env,
      startupCommandDelivery: resume.startupCommandDelivery,
      launchConfig: resume.launchConfig,
      launchAgent: resume.launchAgent,
      launchRuntime: resume.launchRuntime,
      resumeProviderSession: resume.resumeProviderSession,
      spawnIntent: 'user-resume',
      identity: create.identity,
      createMutation: { clientIdentity: 'agent-session-resume', id: request.mutationId },
      ...(request.expectedCheckout ? { expectedCheckout: request.expectedCheckout } : {}),
      onPtySpawnDispatched: create.onPtySpawnDispatched,
      onPtyCreated: create.onPtyCreated,
      signal: request.signal
    })
    const { tab } = created
    if (tab.status !== 'ready' || !tab.ptyId) {
      return refuse('create_failed')
    }
    return {
      ok: true,
      handle: tab.terminal,
      startupPromptCarried: resume.startupPromptCarried,
      paneKey: makePaneKey(tab.parentTabId, tab.leafId),
      ptyId: tab.ptyId
    }
  }
}
