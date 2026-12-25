import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as SessionTabsPublication } from '../../session-tabs/publication/session-tabs-change-publication'
import { OrcaRuntimeWithFailedStartPanes } from './failed-start-pane'
import { MobileChatForkCreation } from './mobile-terminal-chat-fork-create'
import {
  RuntimeMobileTerminalCommands,
  type MobileTerminalCommand,
  type MobileTerminalCommandOptions,
  type MobileTerminalResumeCommand
} from './mobile-terminal-startup'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalCreateOptions } from './terminal-create-options'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeMobileSessionCreateTerminalResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalPresentation } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { SpawnIntent } from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import {
  type RuntimeNavigationTarget,
  navigationTargetsHost
} from '../../../../shared/remote-runtime/session-graph/runtime-navigation'

import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import { personTabListOf, windowOwns } from '../../session-tabs/person/person-workspace-target'
import { seedResumeLaunchIdentity } from '../../../ipc/pty/pane/resume-launch-identity'
// Allow lost-response reconnect retries for one minute; later intentional resumes fork fresh.
const MOBILE_TERMINAL_CREATE_RESULT_TTL_MS = 60_000

/** A placed cross-host fork, bound to the caller that imported it. */
export type ChatForkImportLaunchRef = { importId: string; owner: string }

/** A paired client's terminal create request. */
export type MobileTerminalCreateOptions = {
  terminalImageViewerSupported?: boolean
  afterTabId?: string
  sourceChatFork?: { sessionId: string; throughEntryId?: string }
  sourceChatImport?: ChatForkImportLaunchRef
  forkName?: string
  targetGroupId?: string
  command?: string
  shellOverride?: string
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  startupCommandDelivery?: WorktreeStartupLaunch['startupCommandDelivery']
  agent?: TuiAgent
  agentPrompt?: string
  launchConfig?: SleepingAgentLaunchConfig
  launchAgent?: TuiAgent
  trustWorktreeId?: string
  viewMode?: 'terminal' | 'chat'
  activate?: boolean
  clientNavigationId?: string
  clientMutationId?: string
  supportsSplitGroupPlacement?: boolean
  /** A teammate's create in their agent's Home: their own workspace (`person:`) holds it, never the
   *  host's list. */
  tabList?: string
  signal?: AbortSignal
}

export type OwnedMobileTerminalCreateOptions = {
  /** A paired client's own create or tab open; without it a stopped WSL distro holds the start. */
  wslUserAct?: true
  command?: string
  shellOverride?: string
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  startupCommandDelivery?: WorktreeStartupLaunch['startupCommandDelivery']
  startupFollowup?: TerminalCreateOptions['startupFollowup']
  identity?: { tabId: string; leafId: string; sessionId?: string }
  createMutation?: { clientIdentity: string; id: string }
  launchAgent?: TuiAgent
  trustWorktreeId?: string
  viewMode?: 'terminal' | 'chat'
  targetGroupId?: string
  afterDesktopTabId?: string
  presentation?: RuntimeTerminalPresentation
  surfaceOwner?: false
  supportsSplitGroupPlacement?: boolean
  launchConfig?: SleepingAgentLaunchConfig
  appliedSessionOptions?: TerminalCreateOptions['appliedSessionOptions']
  /** A mail wake's attempt id, so main can tell the process it started. */
  launchToken?: string
  resumeProviderSession?: AgentProviderSessionMetadata
  resumeOrigin?: 'saved'
  spawnIntent?: SpawnIntent
  launchRuntime?: AgentLaunchRuntime
  signal?: AbortSignal
  refuseSleptWorktree?: boolean
  resumesSleepingRecord?: true
  reopensPane?: true
  historySeed?: PtyHistorySeed
  manualStart?: Pick<TerminalCreateOptions, 'assertManualResume' | 'onPtySpawnCommitted'>
  /** See TerminalCreateOptions; a create that throws before it proves nothing spawned. */
  onPtySpawnDispatched?: () => void
  /** The PTY this create produced, reported before publication can fail. */
  onPtyCreated?: (ptyId: string, result: RuntimeTerminalCreate) => void
}

export abstract class OrcaRuntimeWithCreateMobileSessionTerminal extends OrcaRuntimeWithFailedStartPanes {
  private readonly mobileTerminalCommands = new RuntimeMobileTerminalCommands({
    getStore: () => this.store,
    resolveAgentLaunchRuntime: (workspace, agent) =>
      this.resolveAgentLaunchRuntime(workspace, agent)
  })

  protected readonly mobileChatForks = new MobileChatForkCreation({
    getStore: () => this.store,
    ensureStructuredAgentSessionHost: () => this.ensureStructuredAgentSessionHost(),
    prepareSessionResume: (args) => this.aiVault.prepare(args),
    assertStableReadyGraph: (graphEpoch) => this.assertStableReadyGraph(graphEpoch),
    readMobileTabs: (list) => this.mobileSessionTabsByWorktree.get(list),
    resolveAgentLaunchRuntime: (workspace, agent) =>
      this.resolveAgentLaunchRuntime(workspace, agent),
    getAvailableAuthoritativeWindowId: () => this.getAvailableAuthoritativeWindowId(),
    getWorkspaceSession: (list) => this.getWorkspaceSessionForWorktree(list),
    createOwnedTerminal: (...args) => this.createRuntimeOwnedMobileSessionTerminal(...args),
    getLivePty: (handle) => this.getLivePtyForHandle(handle)?.pty,
    getNotifier: () => this.notifier
  })

  protected abstract captureReadyGraphEpoch(): number
  protected abstract assertStableReadyGraph(expectedGraphEpoch: number): void
  protected abstract createRuntimeOwnedMobileSessionTerminal(
    worktreeId: string,
    activate: boolean,
    afterTabId?: string,
    opts?: OwnedMobileTerminalCreateOptions
  ): Promise<RuntimeMobileSessionCreateTerminalResult>

  protected abstract runCreateMobileSessionTerminal(
    worktreeSelector: string,
    opts?: MobileTerminalCreateOptions
  ): Promise<RuntimeMobileSessionCreateTerminalResult>

  protected abstract getValidatedExplicitWorktreeIdSelector(
    selector: string | undefined
  ): string | null

  abstract getExplicitSessionWorktreeIdSelector(selector: string | undefined): string | null

  protected abstract getMobileSessionTabsForWorktree(
    ...args: Parameters<SessionTabsPublication['getMobileSessionTabsForWorktree']>
  ): ReturnType<SessionTabsPublication['getMobileSessionTabsForWorktree']>

  protected resolveMobileSessionResumeCommand(
    workspace: TerminalWorkspaceLaunchScope,
    record: Parameters<RuntimeMobileTerminalCommands['resolveResume']>[1]
  ): MobileTerminalResumeCommand | null {
    return this.mobileTerminalCommands.resolveResume(workspace, record)
  }

  protected resolveMobileSessionTerminalCommand(
    workspace: TerminalWorkspaceLaunchScope,
    opts: MobileTerminalCommandOptions
  ): Promise<MobileTerminalCommand> {
    return this.mobileTerminalCommands.resolveLaunch(workspace, opts)
  }

  async createMobileSessionTerminal(
    worktreeSelector: string,
    opts: {
      afterTabId?: string
      sourceChatFork?: { sessionId: string; throughEntryId?: string }
      sourceChatImport?: ChatForkImportLaunchRef
      forkName?: string
      targetGroupId?: string
      command?: string
      shellOverride?: string
      cwd?: string
      env?: Record<string, string>
      envToDelete?: string[]
      startupCommandDelivery?: WorktreeStartupLaunch['startupCommandDelivery']
      agent?: TuiAgent
      agentPrompt?: string
      launchConfig?: SleepingAgentLaunchConfig
      resumeProviderSession?: AgentProviderSessionMetadata
      launchAgent?: TuiAgent
      trustWorktreeId?: string
      terminalImageViewerSupported?: boolean
      viewMode?: 'terminal' | 'chat'
      activate?: boolean
      select?: boolean
      clientNavigationId?: string
      navigation?: RuntimeNavigationTarget
      clientMutationId?: string
      // Older mobile clients optimistically append; preserve that placement until they advertise
      // split-group ordering support.
      supportsSplitGroupPlacement?: boolean
      /** Who opens it: a teammate's in their agent's Home goes to their own workspace. */
      person: TabPerson
      /** False when the caller isn't that list's own person (`selectsInList`): picked for them alone. */
      selectsList?: boolean
      signal?: AbortSignal
    }
  ): Promise<RuntimeMobileSessionCreateTerminalResult> {
    const navigation = opts.navigation ?? 'all'
    const select = opts.select ?? opts.activate !== false
    const resolveWorktreeId = async () =>
      this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await this.resolveWorkspaceSelector(worktreeSelector)).id
    const list =
      opts.person === 'owner'
        ? null
        : personTabListOf(this.store?.getBots?.() ?? [], await resolveWorktreeId(), opts.person)
    const tabList = list !== null && !windowOwns(list) ? list : undefined
    const runOpts = {
      ...opts,
      // A teammate's own workspace picks it for their devices alone; nothing reaches the host's window.
      activate: tabList
        ? select && opts.selectsList !== false
        : select && navigationTargetsHost(navigation),
      ...(tabList ? { tabList } : {})
    }
    const mutationId = opts.clientMutationId
    const startRun = async (): Promise<RuntimeMobileSessionCreateTerminalResult> => {
      const created = await this.runCreateMobileSessionTerminal(worktreeSelector, runOpts)
      this.seedMobileResumeIdentity(created, opts)
      return created
    }
    let result: RuntimeMobileSessionCreateTerminalResult
    if (!mutationId) {
      result = await startRun()
    } else {
      // Idempotency belongs to the caller; paired devices may reuse mutation ids independently.
      const mutationKey = `${opts.clientNavigationId ?? 'local'}\0${worktreeSelector}\0${mutationId}`
      // Join in-flight creates and briefly retain successes for lost-response retries; drop failures so a genuine retry can start fresh.
      const inflight = this.mobileTerminalCreateByMutationId.get(mutationKey)
      const run = inflight ?? startRun()
      if (!inflight) {
        this.mobileTerminalCreateByMutationId.set(mutationKey, run)
        const drop = (): void => {
          if (this.mobileTerminalCreateByMutationId.get(mutationKey) === run) {
            this.mobileTerminalCreateByMutationId.delete(mutationKey)
          }
        }
        void run.then(() => {
          setTimeout(drop, MOBILE_TERMINAL_CREATE_RESULT_TTL_MS).unref?.()
        }, drop)
      }
      result = await run
    }
    if (select) {
      // A teammate's own workspace is selected in as the host keeps it, as any list is.
      const worktreeId = tabList ?? (await resolveWorktreeId())
      this.applyMobileSessionTabNavigation(
        await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
          includeAgentSenders: false
        }),
        result.tab.id,
        navigation,
        opts.clientNavigationId
      )
    }
    return result
  }

  /** A client-typed resume (phone Session History) names its conversation before the agent does. */
  private seedMobileResumeIdentity(
    created: RuntimeMobileSessionCreateTerminalResult,
    opts: { resumeProviderSession?: AgentProviderSessionMetadata; launchAgent?: TuiAgent }
  ): void {
    if (!opts.resumeProviderSession || !created.tab.terminal) {
      return
    }
    const pty = this.getLivePtyForHandle(created.tab.terminal)?.pty
    const paneKey = this.paneOfPty(pty).paneKey
    // Why: an SSH pane's status rows belong to the relay on that host.
    if (!pty || !paneKey || pty.connectionId) {
      return
    }
    seedResumeLaunchIdentity({
      paneKey,
      launchAgent: opts.launchAgent,
      resumeProviderSession: opts.resumeProviderSession,
      worktreeId: pty.worktreeId,
      // This resume owns the new pane from time zero; reconciled live retries must retain the agent's own report.
      launchedAt: 0
    })
  }
}
