import { personTabListOf, windowOwns } from '../../session-tabs/person/person-workspace-target'
import {
  navigationTargetsHost,
  type RuntimeNavigationTarget
} from '#shared/remote-runtime/session-graph/runtime-navigation'
import { seedResumeLaunchIdentity } from '../../../ipc/pty/pane/resume-launch-identity'
import type { WorktreeStartupLaunch } from '#shared/worktree/creation/launch-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type {
  SleepingAgentLaunchConfig,
  AgentProviderSessionMetadata
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionCreateTerminalResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LivePtyHandle } from '../identity/terminal-handle-records'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyPane } from '../surface/pty-pane-query'
import type { MobileTerminalCreateRuns } from './mobile-terminal-create-runs'
import type { ChatForkImportLaunchRef } from './mobile-terminal-create-options'
import type { ClientTabNavigation } from '../../client/navigation/client-tab-navigation'

// Allow lost-response reconnect retries for one minute; later intentional resumes fork fresh.
const MOBILE_TERMINAL_CREATE_RESULT_TTL_MS = 60_000

export type MobileSessionTerminalCreateRequest = {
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

export type MobileTerminalCreatesHost = {
  getStore(): RuntimeStore | null
  getExplicitWorktreeId(selector: string): string | null
  resolveWorkspace(selector: string): Promise<{ id: string }>
  listTabs(worktreeId: string): Promise<RuntimeMobileSessionTabsResult>
  getLivePty(handle: string): LivePtyHandle | null
  paneOfPty(pty: RuntimePtyWorktreeRecord | undefined): PtyPane
}

/** Creates a terminal for a paired client once per mutation, then selects it where that client looks. */
export class MobileTerminalCreates {
  // Retried mobile creates share their in-flight mutation instead of spawning twice.
  private readonly createByMutationId = new Map<
    string,
    Promise<RuntimeMobileSessionCreateTerminalResult>
  >()

  constructor(
    private readonly host: MobileTerminalCreatesHost,
    private readonly runs: MobileTerminalCreateRuns,
    private readonly navigation: ClientTabNavigation
  ) {}

  async create(
    worktreeSelector: string,
    opts: MobileSessionTerminalCreateRequest
  ): Promise<RuntimeMobileSessionCreateTerminalResult> {
    const navigation = opts.navigation ?? 'all'
    const select = opts.select ?? opts.activate !== false
    const resolveWorktreeId = async () =>
      this.host.getExplicitWorktreeId(worktreeSelector) ??
      (await this.host.resolveWorkspace(worktreeSelector)).id
    const list =
      opts.person === 'owner'
        ? null
        : personTabListOf(
            this.host.getStore()?.getBots?.() ?? [],
            await resolveWorktreeId(),
            opts.person
          )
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
      const created = await this.runs.run(worktreeSelector, runOpts)
      this.seedResumeIdentity(created, opts)
      return created
    }
    let result: RuntimeMobileSessionCreateTerminalResult
    if (!mutationId) {
      result = await startRun()
    } else {
      // Idempotency belongs to the caller; paired devices may reuse mutation ids independently.
      const mutationKey = `${opts.clientNavigationId ?? 'local'}\0${worktreeSelector}\0${mutationId}`
      // Join in-flight creates and briefly retain successes for lost-response retries; drop failures so a genuine retry can start fresh.
      const inflight = this.createByMutationId.get(mutationKey)
      const run = inflight ?? startRun()
      if (!inflight) {
        this.createByMutationId.set(mutationKey, run)
        const drop = (): void => {
          if (this.createByMutationId.get(mutationKey) === run) {
            this.createByMutationId.delete(mutationKey)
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
      this.navigation.apply(
        await this.host.listTabs(worktreeId),
        result.tab.id,
        navigation,
        opts.clientNavigationId
      )
    }
    return result
  }

  /** A client-typed resume (phone Session History) names its conversation before the agent does. */
  private seedResumeIdentity(
    created: RuntimeMobileSessionCreateTerminalResult,
    opts: { resumeProviderSession?: AgentProviderSessionMetadata; launchAgent?: TuiAgent }
  ): void {
    if (!opts.resumeProviderSession || !created.tab.terminal) {
      return
    }
    const pty = this.host.getLivePty(created.tab.terminal)?.pty
    const paneKey = this.host.paneOfPty(pty).paneKey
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
