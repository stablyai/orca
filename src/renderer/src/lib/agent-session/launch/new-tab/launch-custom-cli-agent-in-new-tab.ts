import type { LaunchAgentInNewTabArgs } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-args'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import {
  type agentTabLaunchStore,
  resolveAgentLaunchExecutionContext
} from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'
import { refuseUnavailableAgentTabLaunch } from './launch-agent-tab-refusal'
import type { AgentTabLaunchOutcome } from './launch-agent-in-new-tab-host-agents'
import { readAgentLaunchPreferencesForWorktree } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import {
  buildCustomCliStartupPlan,
  type CustomCliAgentConfig
} from '#shared/agent-launch/custom-cli-agents'
import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import { parseCustomAcpArgsText } from '#shared/acp/custom-acp-agents'
import { useAppStore } from '@/store/index'
import { customCliAgentStayedRunning } from './custom-cli-agent-start'
import { pasteDraftWhenAgentReady } from '@/lib/agent-session/messaging/paste/agent-paste-draft'

/** A tab the user closed needs no failure notice. */
function tabIsOpen(worktreeId: string, tabId: string): boolean {
  return (useAppStore.getState().tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === tabId)
}

export function tryLaunchCustomCliAgentInNewTab(
  store: ReturnType<typeof agentTabLaunchStore>,
  args: LaunchAgentInNewTabArgs,
  notifyFailure: boolean
): AgentTabLaunchOutcome | undefined {
  const hostCustom = readAgentLaunchPreferencesForWorktree(store, args.worktreeId).customCliAgents
  const config = (hostCustom ?? store.settings?.customCliAgents ?? []).find(
    (entry) => entry.id === args.agent
  )
  return config ? launchCustomCliAgentInNewTab(store, args, config, notifyFailure) : undefined
}

/** Opens a terminal tab running a user-configured custom CLI agent. */
function launchCustomCliAgentInNewTab(
  store: ReturnType<typeof agentTabLaunchStore>,
  args: LaunchAgentInNewTabArgs,
  config: CustomCliAgentConfig,
  notifyFailure: boolean
): AgentTabLaunchOutcome {
  const executionContext = resolveAgentLaunchExecutionContext(store, {
    worktreeId: args.worktreeId,
    launchPlatform: args.launchPlatform,
    workspaceExecutionHostId: args.workspaceExecutionHostId
  })
  if ('unavailable' in executionContext) {
    return refuseUnavailableAgentTabLaunch(args, executionContext.unavailable, notifyFailure)
  }
  const { resolvedLaunchPlatform, queuedShell } = executionContext
  const extraArgs = args.agentArgs?.trim()
    ? parseCustomAcpArgsText(args.agentArgs, resolvedLaunchPlatform)
    : undefined
  const plan = buildCustomCliStartupPlan(config, {
    platform: resolvedLaunchPlatform,
    shell: queuedShell,
    extraArgs,
    prompt: args.prompt,
    promptDelivery: args.promptDelivery
  })
  args.focusIntent?.cancel()
  if (args.beforeSurfaceOpen?.({ kind: 'local-terminal' }) === false) {
    return null
  }
  const tab = store.createTab(args.worktreeId, args.groupId, undefined, {
    ...(args.placementFixed ? { placementFixed: true } : {}),
    quickCommandLabel: args.quickCommandLabel ?? config.name,
    ...(args.initialCwd?.trim() ? { startupCwd: args.initialCwd } : {}),
    ...(args.pendingActivationSpawn ? { pendingActivationSpawn: true } : {}),
    ...(args.activate === false ? { activate: false } : {}),
    pendingStartup: {
      ...(args.trustWorktreeId ? { trustWorktreeId: args.trustWorktreeId } : {}),
      command: plan.launchCommand,
      env: plan.env,
      launchConfig: plan.launchConfig,
      customCliAgent: {
        agent: config.id,
        displayName: config.name,
        icon: customAcpAgentIcon(config)
      }
    }
  })
  let promptDeliveryResult: Promise<{ delivered: boolean; failureNotified: boolean }> | undefined
  if (plan.pasteDraftAfterLaunch !== null) {
    const submit = args.promptDelivery !== 'draft'
    const deliveryPromise = pasteDraftWhenAgentReady({
      tabId: tab.id,
      content: plan.pasteDraftAfterLaunch,
      submit,
      forcePaste: true,
      ...(args.onPromptDeliveryUnconfirmed
        ? { onUnconfirmedDelivery: args.onPromptDeliveryUnconfirmed }
        : {})
    }).then((delivered) => {
      if (delivered) {
        args.onPromptDelivered?.()
      }
      return { delivered, failureNotified: false }
    })
    promptDeliveryResult = deliveryPromise
    void deliveryPromise.catch((error) =>
      console.error('Custom CLI prompt delivery failed after launch', error)
    )
  } else if (args.prompt?.trim() && args.onPromptDelivered) {
    const { onPromptDelivered } = args
    // Why: callers delete their only copy (review notes) on delivery, and a CLI that never started took nothing.
    promptDeliveryResult = customCliAgentStayedRunning(tab.id).then((delivered) => {
      if (delivered) {
        onPromptDelivered()
      }
      return { delivered, failureNotified: !delivered && !tabIsOpen(args.worktreeId, tab.id) }
    })
  }
  if (args.activate !== false) {
    store.setActiveTabType('terminal', args.worktreeId)
  }
  persistAgentLaunchTabOrder(args.worktreeId, tab.id)
  return {
    surface: { kind: 'local-terminal', tabId: tab.id },
    pasteDraftAfterLaunch: plan.pasteDraftAfterLaunch !== null,
    ...(promptDeliveryResult ? { promptDeliveryResult } : {})
  }
}
