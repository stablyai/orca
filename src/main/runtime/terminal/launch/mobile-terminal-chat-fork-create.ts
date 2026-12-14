import {
  OrcaRuntimeWithCreateMobileSessionTerminal,
  type MobileTerminalCreateOptions,
  type OwnedMobileTerminalCreateOptions
} from './mobile-terminal-create'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { RuntimeMobileSessionCreateTerminalResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  prepareStructuredChatCliFork,
  isStructuredChatCliForkSourceCurrent
} from '../../../ai-vault/structured-sessions/structured-chat-cli-fork'
import { buildMobileTerminalChatFork } from './mobile-terminal-chat-fork'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  executionRuntimePlatform,
  type AgentLaunchRuntime
} from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { applyRemoteViewerLaunchEnv } from './remote-viewer-launch-env'
import { deterministicAgentSessionUuid } from './runtime-agent-launch-resolution'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import {
  agentLaunchRepairRefusal,
  PROJECT_RUNTIME_REPAIR_REQUIRED_CODE
} from '../../../../shared/execution-host/project-runtime-repair-message'
import {
  resolvePlainTerminalProjectRuntime,
  resolvePlainTerminalPtyOptions
} from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { resolveSessionTabRow } from '../../../../shared/workspace-layout/old-client/old-client-session-tab-rows'

export function resolveSavedChatForkAnchor(
  session: WorkspaceSessionState | null,
  worktreeId: string,
  rowId: string | undefined
): { afterDesktopTabId?: string; targetGroupId?: string } {
  if (!session || !rowId) {
    return {}
  }
  recordLayoutFallback('chat_fork_anchor.whole_partition_load')
  const workspace = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    nameBasedLoadContext()
  ).layout.workspaces[worktreeId]
  const tab = workspace && resolveSessionTabRow(workspace, rowId)?.tab
  const group = tab && workspace?.groups.find((entry) => entry.tabOrder.includes(tab.id))
  // A live window can publish a chat before saving its layout; placement must not block its fork.
  return group && tab ? { afterDesktopTabId: tab.id, targetGroupId: group.id } : {}
}

export abstract class OrcaRuntimeWithMobileChatForkCreate extends OrcaRuntimeWithCreateMobileSessionTerminal {
  protected abstract captureReadyGraphEpoch(): number
  protected abstract assertStableReadyGraph(expectedGraphEpoch: number): void
  protected abstract createRuntimeOwnedMobileSessionTerminal(
    worktreeId: string,
    activate: boolean,
    afterTabId?: string,
    opts?: OwnedMobileTerminalCreateOptions
  ): Promise<RuntimeMobileSessionCreateTerminalResult>

  async resolveStructuredChatCliForkLaunchRuntime(
    workspaceId: string,
    agent: string,
    options?: { desktopPlainFolderSpawn?: boolean }
  ): Promise<(AgentLaunchRuntime & { workspacePath: string }) | undefined> {
    if (!isTuiAgent(agent)) {
      return undefined
    }
    const scope = await this.resolveTerminalWorkspaceLaunchScope(`id:${workspaceId}`, undefined, {
      readOnly: true
    })
    const store = this.store
    if (
      !options?.desktopPlainFolderSpawn ||
      !scope.folderWorkspace ||
      scope.connectionId ||
      !store
    ) {
      return { ...this.resolveAgentLaunchRuntime(scope, agent), workspacePath: scope.path }
    }
    const runtime = resolvePlainTerminalProjectRuntime(store, scope.id, scope)
    if (process.platform === 'win32' && runtime?.status === 'repair-required') {
      throw new OrchestrationError(
        PROJECT_RUNTIME_REPAIR_REQUIRED_CODE,
        agentLaunchRepairRefusal(runtime.repair)
      )
    }
    return {
      platform: executionRuntimePlatform(runtime, scope.path, process.platform),
      pty: resolvePlainTerminalPtyOptions(store, store.getSettings(), scope.id, undefined, scope),
      workspacePath: scope.path
    }
  }

  protected async createMobileChatForkTerminal(args: {
    workspace: TerminalWorkspaceLaunchScope
    worktreeId: string
    /** The tab list the fork joins; a teammate's own is headless, as on a paired server. */
    list: string
    opts: MobileTerminalCreateOptions
    afterTabId?: string
    graphEpoch: number
  }): Promise<RuntimeMobileSessionCreateTerminalResult> {
    const { workspace, worktreeId, list, opts, afterTabId, graphEpoch } = args
    const sourceId = opts.sourceChatFork?.sessionId
    const mutationId = opts.clientMutationId
    if (
      !sourceId ||
      !mutationId ||
      workspace.connectionId ||
      isWslUncPath(workspace.path) ||
      !this.store
    ) {
      throw new Error('chat_fork_runtime_incompatible')
    }
    const store = this.store
    const preflight = await (async () => {
      try {
        await this.ensureStructuredAgentSessionHost()
        let preflightRuntime: AgentLaunchRuntime | undefined
        const prepared = await prepareStructuredChatCliFork(
          { sourceChat: { sessionId: sourceId, workspaceId: worktreeId }, fork: true },
          (prepareArgs) => this.aiVault.prepare(prepareArgs),
          {
            resolveTerminalLaunchRuntime: ({ agent }) => {
              preflightRuntime = isTuiAgent(agent)
                ? this.resolveAgentLaunchRuntime(workspace, agent)
                : undefined
              return preflightRuntime && { ...preflightRuntime, workspacePath: workspace.path }
            }
          }
        )
        this.assertStableReadyGraph(graphEpoch)
        if (
          !isStructuredChatCliForkSourceCurrent(sourceId, worktreeId) ||
          !this.mobileSessionTabsByWorktree
            .get(list)
            ?.tabs.some((tab) => tab.type === 'agent-session' && tab.sessionId === sourceId)
        ) {
          throw new Error('chat_fork_source_unavailable')
        }
        if (opts.signal?.aborted) {
          throw new Error('client_disconnected')
        }
        const sourceAgent = prepared.cliForkSource?.agent
        if (!sourceAgent || !isTuiAgent(sourceAgent)) {
          throw new Error('chat_fork_source_unavailable')
        }
        const settings = store.getSettings()
        const launchRuntime =
          preflightRuntime ?? this.resolveAgentLaunchRuntime(workspace, sourceAgent)
        const startup = applyRemoteViewerLaunchEnv(
          buildMobileTerminalChatFork({
            prepared,
            settings,
            runtime: launchRuntime
          }),
          opts.terminalImageViewerSupported
        )
        const windowId = windowOwns(list) ? this.getAvailableAuthoritativeWindowId() : null
        const placement = resolveSavedChatForkAnchor(
          this.getWorkspaceSessionForWorktree(list),
          list,
          afterTabId
        )
        const phoneAnchor = this.mobileSessionTabsByWorktree
          .get(list)
          ?.tabs.some((tab) => tab.id === afterTabId)
          ? afterTabId
          : undefined
        return {
          startup,
          launchRuntime,
          windowId,
          phoneAnchor,
          ...placement,
          targetGroupId: opts.targetGroupId ?? placement.targetGroupId
        }
      } catch (error) {
        const code =
          error instanceof OrchestrationError
            ? error.code
            : error instanceof Error
              ? error.message
              : ''
        if (code === 'This session cannot be opened in the CLI.') {
          throw new Error('chat_fork_runtime_incompatible')
        }
        if (
          code === 'chat_fork_source_unavailable' ||
          code === 'chat_fork_runtime_incompatible' ||
          code === PROJECT_RUNTIME_REPAIR_REQUIRED_CODE ||
          code === 'runtime_unavailable' ||
          code === 'client_disconnected'
        ) {
          throw error
        }
        console.warn('[mobile-chat-fork] preparation failed:', error)
        throw new Error('chat_fork_source_unavailable')
      }
    })()
    const { startup, launchRuntime, windowId, phoneAnchor, targetGroupId, afterDesktopTabId } =
      preflight
    const desktop = getRuntimeDesktopSurface()
    const clientIdentity = opts.clientNavigationId ?? 'local'
    const seed = `${clientIdentity}\0${worktreeId}\0${mutationId}`
    const releaseThrottle =
      windowId !== null ? (desktop.holdRendererPublication?.(windowId) ?? (() => {})) : () => {}
    try {
      const created = await this.createRuntimeOwnedMobileSessionTerminal(
        list,
        opts.activate !== false,
        phoneAnchor,
        {
          // The phone user's own fork.
          wslUserAct: true,
          ...startup,
          identity: {
            tabId: deterministicAgentSessionUuid(`mobile-chat-fork-tab\0${seed}`),
            leafId: deterministicAgentSessionUuid(`mobile-chat-fork-leaf\0${seed}`)
          },
          createMutation: { clientIdentity, id: mutationId },
          afterDesktopTabId,
          targetGroupId,
          viewMode: 'terminal',
          supportsSplitGroupPlacement: opts.supportsSplitGroupPlacement,
          presentation: 'background',
          signal: opts.signal
        }
      )
      if (windowId === null) {
        return created
      }
      const tab = created.tab
      const pty =
        typeof tab.terminal === 'string' ? this.getLivePtyForHandle(tab.terminal)?.pty : null
      if (
        typeof tab.terminal !== 'string' ||
        !pty ||
        !tab.ptyId ||
        !tab.incarnationId ||
        pty.incarnationId !== tab.incarnationId ||
        !desktop.hasLiveRenderer(windowId)
      ) {
        return { ...created, warning: 'desktop-tab-not-shown' }
      }
      try {
        if (!this.notifier?.revealTerminalSession) {
          throw new Error('runtime_unavailable')
        }
        const revealed = await this.notifier.revealTerminalSession(worktreeId, {
          ptyId: tab.ptyId,
          tabId: tab.parentTabId,
          leafId: tab.leafId,
          title: pty.title,
          ...(startup.cwd ? { cwd: startup.cwd } : {}),
          ...(pty.launchConfig ? { launchConfig: pty.launchConfig } : {}),
          ...(pty.launchToken ? { launchToken: pty.launchToken } : {}),
          ...(pty.launchAgent ? { launchAgent: pty.launchAgent } : {}),
          viewMode: 'terminal',
          ...(targetGroupId ? { targetGroupId } : {}),
          ...(afterDesktopTabId ? { afterTabId: afterDesktopTabId } : {}),
          ...(launchRuntime.pty.shellOverride
            ? { shellOverride: launchRuntime.pty.shellOverride }
            : {}),
          activate: false,
          focus: false,
          presentation: 'background',
          surfaceOwner: false,
          expectedProcessIdentity: {
            terminalHandle: tab.terminal,
            incarnationId: tab.incarnationId
          }
        })
        if (
          !revealed ||
          revealed.tabId !== tab.parentTabId ||
          !revealed.identity ||
          revealed.identity.ptyId !== tab.ptyId ||
          revealed.identity.leafId !== tab.leafId
        ) {
          throw new Error('terminal_reveal_identity_mismatch')
        }
        if (this.getLivePtyForHandle(tab.terminal)?.pty.incarnationId !== tab.incarnationId) {
          throw new Error('terminal_reveal_identity_mismatch')
        }
      } catch (error) {
        console.warn('[mobile-chat-fork] desktop materialization failed:', error)
        return { ...created, warning: 'desktop-tab-not-shown' }
      }
      return created
    } finally {
      releaseThrottle()
    }
  }
}
