import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch
} from '../../../../../../shared/worktree/creation/launch-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { shouldAutoCreateInitialTerminal } from '@/lib/workspace/activation/initial-surface/initial-terminal'
import { awaitsWorktreeDeleteRetry } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import { hasSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'
import { isTerminalWorkspaceEmptiedOnPurpose } from '../../../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import { shouldSeedWorktreePrimaryTerminal } from '../../../../../../shared/worktree/creation/worktree-first-surface'
import { createSequencedSetupAgentCommands } from '../../../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { getSetupRunnerCommandPlatformForPath } from '../../../../../../shared/agent-launch/startup/setup-runner-command'
import { agentKindToTuiAgent } from '../../../../../../shared/agent-status/identity/agent-kind'
import { useAppStore } from '@/store/index'
import { queueHookCommandsForFirstWorktreeTab } from '@/lib/workspace/creation/setup/hook-command-delayed-delivery'
import { resolveWorkspaceTerminalHostAuthority } from '@/lib/workspace/ownership/workspace-terminal-host-authority'
import { seedNativeChatAppliedSessionOptions } from '../../../../../../shared/native-chat/input/session-options/native-chat-session-option-cache'
import type {
  InitialTerminalOptions,
  WorktreeActivationStore
} from '@/lib/workspace/activation/worktree-activation-store-contract'
import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'
import {
  queueSetupAndIssueCommands,
  type IssueCommandLaunch
} from '@/lib/workspace/activation/initial-surface/worktree-setup-issue-command-queue'
import { applyDefaultTerminalTabs } from '@/lib/workspace/activation/initial-surface/worktree-default-terminal-tabs'
import { openDefaultAgentChatInEmptyWorkspace } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-agent-chat'
import { isEmptyWorkspaceDefaultSurfacePending } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import { SETUP_COMPLETION_TOKEN_ENV } from '../../../../../../shared/agent-launch/startup/setup-completion-marker'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { findPendingWorktreeCreationId } from '../../creation/pending-worktree-creation'

function getSetupRunnerCommandPlatformForLaunch(setup: WorktreeSetupLaunch): 'windows' | 'posix' {
  return getSetupRunnerCommandPlatformForPath(
    setup.runnerScriptPath,
    navigator.userAgent.includes('Windows') ? 'windows' : 'posix'
  )
}

export type GatedEmptyWorkspaceReseedIntent = {
  callerProvidesSurface: boolean
  seedUserDefaultSurface: boolean
  initialCwd?: string
  executionHostId?: ExecutionHostId
}

/** Re-seed after an empty gate unless its activation owns the surface or no longer owns the host. */
export function reseedGatedEmptyWorkspace(
  workspaceKey: string,
  intent: GatedEmptyWorkspaceReseedIntent
): void {
  const { callerProvidesSurface, seedUserDefaultSurface, executionHostId, initialCwd } = intent
  const state = useAppStore.getState()
  if (
    callerProvidesSurface === true ||
    isEmptyWorkspaceDefaultSurfacePending(workspaceKey) ||
    state.activeWorktreeId !== workspaceKey ||
    (executionHostId !== undefined && state.activeWorkspaceExecutionHostId !== executionHostId)
  ) {
    return
  }
  ensureWorktreeHasInitialTerminal(
    state,
    workspaceKey,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      reseedEmptiedWorkspace: true,
      ...(initialCwd ? { initialCwd } : {}),
      ...(seedUserDefaultSurface ? { seedUserDefaultSurface: true } : {})
    }
  )
}

export function ensureWorktreeHasInitialTerminal(
  store: WorktreeActivationStore,
  worktreeId: string,
  startup?: WorktreeStartupPayload,
  setup?: WorktreeSetupLaunch,
  issueCommand?: IssueCommandLaunch,
  defaultTabs?: WorktreeDefaultTabsLaunch,
  opts?: InitialTerminalOptions
): string | null {
  const { renderableTabCount } = store.reconcileWorktreeTabModel(worktreeId)
  // Editor/browser-only workspaces need no extra terminal merely because the legacy terminal slice is empty.
  const ownerState =
    store.settings !== undefined || store.repos !== undefined || store.worktreesByRepo !== undefined
      ? store
      : useAppStore.getState()
  let sequencedStartup = startup
  let wrappedSetupCommandStr: string | undefined
  // Opt-in: main watches this token to close a Setup tab that finishes with exit 0.
  const setupCompletionToken =
    setup && useAppStore.getState().settings?.autoCloseSetupTerminalOnSuccess === true
      ? createNonSecureContextUuid()
      : undefined

  if (startup && setup?.waitForAgentStartup === true) {
    const platform = getSetupRunnerCommandPlatformForLaunch(setup)
    const sequenced = createSequencedSetupAgentCommands({
      runnerScriptPath: setup.runnerScriptPath,
      startupCommand: startup.command,
      platform,
      shell: setup.shell,
      ...(setupCompletionToken ? { completionToken: setupCompletionToken } : {})
    })
    sequencedStartup = {
      ...startup,
      command: sequenced.startupCommand,
      ...(sequenced.startupEnv ? { env: { ...startup.env, ...sequenced.startupEnv } } : {})
    }
    wrappedSetupCommandStr = sequenced.setupCommand
    setup = { ...setup, envVars: { ...setup.envVars, ...sequenced.setupEnv } }
  }
  if (setup && setupCompletionToken) {
    setup = {
      ...setup,
      envVars: { ...setup.envVars, [SETUP_COMPLETION_TOKEN_ENV]: setupCompletionToken }
    }
  }

  const backendStartupTerminalSpawned = opts?.backendStartupTerminalSpawned === true
  const hostAuthority = resolveWorkspaceTerminalHostAuthority(
    ownerState,
    worktreeId,
    opts?.executionHostId
  )
  // Explicit spawn evidence survives new-worktree ownership races; later activations also defer to host-owned terminal creation.
  if (backendStartupTerminalSpawned || hostAuthority === 'live') {
    const existingTerminalTabId = store.tabsByWorktree[worktreeId]?.[0]?.id
    if (existingTerminalTabId && (setup || issueCommand)) {
      queueSetupAndIssueCommands(
        store,
        worktreeId,
        existingTerminalTabId,
        setup,
        issueCommand,
        wrappedSetupCommandStr,
        opts
      )
      return existingTerminalTabId
    }
    if (existingTerminalTabId && backendStartupTerminalSpawned) {
      return existingTerminalTabId
    }
    if (setup || issueCommand) {
      // Runtime tabs mirror asynchronously; retain commands until the first tab arrives.
      queueHookCommandsForFirstWorktreeTab({
        worktreeId,
        ...(opts?.executionHostId ? { executionHostId: opts.executionHostId } : {}),
        deliver: (state, firstTerminalTabId) =>
          queueSetupAndIssueCommands(
            state,
            worktreeId,
            firstTerminalTabId,
            setup,
            issueCommand,
            wrappedSetupCommandStr,
            opts
          )
      })
    }
    return null
  }

  const hasExplicitLaunchWork = Boolean(sequencedStartup || setup || issueCommand)
  const pendingCreationId = findPendingWorktreeCreationId(
    ownerState.pendingWorktreeCreations,
    worktreeId
  )
  // Why: a checkout can become selectable before creation has handed off its chosen surface.
  if (
    pendingCreationId &&
    opts?.worktreeCreationId !== pendingCreationId &&
    !hasExplicitLaunchWork
  ) {
    return null
  }
  if (
    renderableTabCount === 0 &&
    !shouldSeedWorktreePrimaryTerminal({
      hasPrimarySurface: false,
      callerProvidesSurface: opts?.callerProvidesSurface === true,
      startupNeedsTerminal: sequencedStartup !== undefined,
      issueCommandNeedsTerminal: issueCommand !== undefined
    }) &&
    !defaultTabs?.tabs.length &&
    opts?.createNewTerminalForStartup !== true
  ) {
    queueSetupAndIssueCommands(
      store,
      worktreeId,
      null,
      setup,
      undefined,
      wrappedSetupCommandStr,
      opts
    )
    return null
  }
  // Only passive startup honors last-close tombstones; explicit activation requests a surface because closing the last terminal normally deactivates. Runtime-owned live sessions bail above, editor/browser survivors remain renderable, and pane moves/retirement intentionally allow reseeding.
  const shouldHonourClosedTerminalTombstone =
    isTerminalWorkspaceEmptiedOnPurpose(store, worktreeId) && opts?.reseedEmptiedWorkspace !== true
  // An unanswered host is not empty; seeding there adds a tab per launch (STA-4658). Explicit launch requests below remain ungated.
  const shouldAutoCreate =
    hostAuthority === 'none' &&
    shouldAutoCreateInitialTerminal(renderableTabCount, shouldHonourClosedTerminalTombstone) &&
    // Requested default tabs are explicit content; only the bare default yields to a waiting split chooser.
    (Boolean(defaultTabs?.tabs.length) ||
      !hasSplitLandingGroup(useAppStore.getState(), worktreeId)) &&
    !awaitsWorktreeDeleteRetry(worktreeId, opts?.executionHostId)
  const shouldCreateForExplicitWork = renderableTabCount === 0 && hasExplicitLaunchWork
  const shouldCreateNewStartupTerminal =
    opts?.createNewTerminalForStartup === true && sequencedStartup !== undefined
  if (!shouldAutoCreate && !shouldCreateForExplicitWork && !shouldCreateNewStartupTerminal) {
    const existingTerminalTabId = store.tabsByWorktree[worktreeId]?.[0]?.id ?? null
    const queuedOnExisting = existingTerminalTabId !== null && Boolean(setup || issueCommand)
    // Main can adopt the startup tab yet fail setup spawn; renderer still runs returned fallback
    // setup. Editor- or browser-only workspaces run it in its own tab.
    if (queuedOnExisting || setup) {
      queueSetupAndIssueCommands(
        store,
        worktreeId,
        existingTerminalTabId,
        setup,
        existingTerminalTabId ? issueCommand : undefined,
        wrappedSetupCommandStr,
        opts
      )
    }
    return queuedOnExisting ? existingTerminalTabId : null
  }

  const templatedTabId = applyDefaultTerminalTabs(
    store,
    worktreeId,
    sequencedStartup,
    setup,
    issueCommand,
    defaultTabs,
    wrappedSetupCommandStr,
    opts
  )
  if (templatedTabId) {
    return templatedTabId
  }
  if (
    opts?.seedUserDefaultSurface === true &&
    !hasExplicitLaunchWork &&
    opts.activateCreatedTabs !== false
  ) {
    const defaultChat = openDefaultAgentChatInEmptyWorkspace(
      worktreeId,
      () =>
        ensureWorktreeHasInitialTerminal(
          store,
          worktreeId,
          startup,
          setup,
          issueCommand,
          defaultTabs,
          { ...opts, seedUserDefaultSurface: false }
        ) !== null,
      opts.initialCwd
    )
    if (defaultChat) {
      return defaultChat.primaryTabId
    }
  }

  // Activation-created PTY spawns must not count as activity and reshuffle Recent.
  // Stamp before hooks so chat/provider chrome can resolve agent identity immediately.
  const launchAgent =
    sequencedStartup?.launchAgent ??
    (sequencedStartup?.telemetry
      ? (agentKindToTuiAgent(sequencedStartup.telemetry.agent_kind) ?? undefined)
      : undefined)
  const terminalTab = store.createTab(worktreeId, undefined, undefined, {
    pendingActivationSpawn: true,
    ...(launchAgent ? { launchAgent } : {}),
    ...(opts?.activateCreatedTabs === false ? { activate: false } : {}),
    ...(sequencedStartup ? { pendingStartup: sequencedStartup } : {}),
    ...(opts?.initialCwd ? { initialCwd: opts.initialCwd } : {})
  })
  if (opts?.activateCreatedTabs !== false) {
    store.setActiveTab(terminalTab.id)
  }
  if (sequencedStartup && launchAgent) {
    seedNativeChatAppliedSessionOptions(
      terminalTab.id,
      launchAgent,
      sequencedStartup.sessionOptions
    )
  }
  queueSetupAndIssueCommands(
    store,
    worktreeId,
    terminalTab.id,
    setup,
    issueCommand,
    wrappedSetupCommandStr,
    opts
  )

  return terminalTab.id
}
