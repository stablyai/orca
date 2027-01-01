import { launchAgentInWebHostTab } from '@/lib/agent-session/launch/new-tab/launch-agent-web-host-tab'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { settleAgentTabLaunch } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { adoptAgentSessionLaunchVerdict } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { StructuredLaunchTerminal } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'
import { buildWorktreeCreationStartupOpt } from '@/lib/workspace/creation/worktree-creation-flow-startup'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorktreeCreationRequest } from './pending-worktree-creation'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorktreeDefaultTabsLaunch } from '#shared/worktree/creation/launch-types'
import type { CreatedWorktreeResult } from '@/store/slices/worktrees/create/worktree-create-payload'
import type { windowStartupAfterCreate } from '@/lib/workspace/creation/worktree-creation-host-agent-launch'
import { useAppStore } from '@/store/index'
import { requestBackgroundTerminalWorktreeMount } from '@/store/terminals/mounting/background-terminal-worktree-mount'

/** Mount startup-owing tabs without activating: hidden workspaces otherwise never run renderer agent/setup/issue startup despite announcing readiness. */
export function mountCreatedWorktreeStartupTabsInBackground(worktreeId: string): void {
  const state = useAppStore.getState()
  const tabIds = (state.tabsByWorktree[worktreeId] ?? [])
    .map((tab) => tab.id)
    .filter(
      (tabId) =>
        state.pendingStartupByTabId[tabId] !== undefined ||
        state.pendingIssueCommandSplitByTabId[tabId] !== undefined
    )
  if (tabIds.length > 0) {
    requestBackgroundTerminalWorktreeMount({ worktreeId, tabIds })
  }
}

/** Host-declined chats keep background creates in place without navigation (#23974); still-visible creates use normal agent-tab fallback. */
export function openBackgroundDeclinedTerminal(
  args: { request: WorktreeCreationRequest; worktreeId: string },
  host: RuntimeClientTarget,
  heldChatMessage: string | undefined,
  signal?: AbortSignal
): StructuredLaunchTerminal {
  const built = buildWorktreeCreationStartupOpt(args.request, false)
  // The submit-time plan never saw a message sent while the worktree was created; leave it unsent in the agent's input.
  const startup =
    built && heldChatMessage && !built.draftPrompt
      ? { ...built, draftPrompt: heldChatMessage }
      : built
  if (host.kind === 'environment' && args.request.agent && isTuiAgent(args.request.agent)) {
    const completion = launchAgentInWebHostTab({
      ...(built?.freshAgentLaunch ?? args.request.launchInputs),
      submitFollowup: true,
      agent: args.request.agent,
      environmentId: host.environmentId,
      worktreeId: args.worktreeId,
      prompt: heldChatMessage ?? args.request.launchDraftPrompt ?? args.request.quickPrompt,
      promptDelivery: heldChatMessage || args.request.launchDraftPrompt ? 'draft' : 'auto-submit',
      activate: false,
      selectWorktree: false,
      isCancelled: () => signal?.aborted === true
    })
    return {
      opened: true,
      completion,
      promptDeliveryResult: completion.then(({ delivered, failureNotified }) => ({
        delivered,
        failureNotified
      }))
    }
  }
  if (!startup) {
    return { opened: false }
  }
  // This machine seeds the agent terminal itself; a background workspace mounts it without showing it.
  const tabId = ensureWorktreeHasInitialTerminal(
    useAppStore.getState(),
    args.worktreeId,
    startup,
    undefined,
    undefined,
    undefined,
    { activateCreatedTabs: false, createNewTerminalForStartup: true }
  )
  mountCreatedWorktreeStartupTabsInBackground(args.worktreeId)
  return { opened: tabId !== null }
}

/** Seed explicit setup/issue/agent terminals for a backgrounded create without activating it. */
export function seedBackgroundWorktreeCreationTerminals(args: {
  readonly worktreeId: string
  readonly request: Pick<WorktreeCreationRequest, 'agent' | 'issueCommand'>
  readonly result: Pick<CreatedWorktreeResult, 'setup'>
  readonly windowStartup: ReturnType<typeof windowStartupAfterCreate>
  readonly defaultTabs: WorktreeDefaultTabsLaunch | undefined
  readonly setupIsOnlySurface: boolean
  readonly structuredLaunch: boolean
  readonly backendSpawned: boolean
  readonly onCreationHost: { executionHostId?: ExecutionHostId }
  /** The paired server that owns the workspace, where the caller knows it; absent looks it up. */
  readonly runtimeEnvironmentId?: string | null
  readonly activateCreatedTabs?: boolean
  readonly onSetupTabCreated?: (tabId: string) => void
}): string | null {
  const {
    worktreeId,
    request,
    result,
    windowStartup,
    defaultTabs,
    setupIsOnlySurface,
    structuredLaunch,
    backendSpawned,
    onCreationHost,
    activateCreatedTabs = false,
    onSetupTabCreated
  } = args
  const startupOpt = windowStartup.startup
  const hasExplicitTerminalWork = Boolean(
    startupOpt || result.setup || request.issueCommand || defaultTabs
  )
  const callerProvidesSurface = request.agent !== null || setupIsOnlySurface
  let primaryTabId: string | null = null
  if (request.agent === null || hasExplicitTerminalWork) {
    try {
      primaryTabId = ensureWorktreeHasInitialTerminal(
        useAppStore.getState(),
        worktreeId,
        startupOpt,
        result.setup,
        request.issueCommand,
        defaultTabs,
        {
          activateCreatedTabs,
          ...(onSetupTabCreated ? { onSetupTabCreated } : {}),
          ...onCreationHost,
          ...(callerProvidesSurface ? { callerProvidesSurface: true } : {}),
          ...windowStartup.terminalOptions
        }
      )
    } catch (error) {
      console.error('worktree create: initial terminal seeding failed', worktreeId, error)
    }
    try {
      mountCreatedWorktreeStartupTabsInBackground(worktreeId)
    } catch (error) {
      console.error('worktree create: background terminal mount failed', worktreeId, error)
    }
  }
  if (!structuredLaunch && !backendSpawned) {
    try {
      ensureWebRuntimeWorktreeTerminalAfterWake(worktreeId, {
        startup: startupOpt,
        agent: isTuiAgent(windowStartup.agent) ? windowStartup.agent : null,
        activate: false,
        ...(args.runtimeEnvironmentId !== undefined
          ? { runtimeEnvironmentId: args.runtimeEnvironmentId }
          : {}),
        // Why: this client just created the workspace, so it starts empty.
        unknownHostCountIsEmpty: true
      })
    } catch (error) {
      console.error('worktree create: after-wake terminal seeding failed', worktreeId, error)
    }
  }
  return primaryTabId
}

/** Fall back to a terminal tab when the layout owner refuses a structured chat tab for plain-text prompt input. */
export async function openLayoutRefusedWorktreeTerminalFallback(args: {
  readonly creationId: string
  readonly worktreeId: string
  readonly agent: TuiAgent
  readonly request: WorktreeCreationRequest
  readonly prompt: string
  readonly promptDelivery?: 'draft' | 'submit-after-ready' | 'auto-submit'
  readonly activate: boolean
}): Promise<{ readonly reached: boolean; readonly primaryTabId: string | null }> {
  const { launchAgentInNewTabWithOutcome } =
    await import('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab')
  const fallback = launchAgentInNewTabWithOutcome({
    agent: args.agent,
    ...args.request.launchInputs,
    worktreeId: args.worktreeId,
    prompt: args.prompt,
    promptDelivery: args.promptDelivery,
    activate: args.activate,
    agentSessionLaunchPlan: adoptAgentSessionLaunchVerdict({
      route: 'terminal-tui',
      requestId: args.creationId,
      agent: args.agent,
      worktreeId: args.worktreeId
    })
  })
  // A paired host accepts before it creates; only the created terminal holds the message.
  const settledFallback = await settleAgentTabLaunch(fallback)
  if (settledFallback.kind === 'terminal' && fallback && !('refused' in fallback)) {
    return {
      reached: true,
      primaryTabId: fallback.surface.kind === 'local-terminal' ? fallback.surface.tabId : null
    }
  }
  return { reached: false, primaryTabId: null }
}
