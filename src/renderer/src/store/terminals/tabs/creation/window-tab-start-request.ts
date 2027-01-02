// The startup a window tab's `terminal.create` hands main, and its pane-side fences.
import { toAgentLaunchPreferences } from '#shared/agent-launch/choices/agent-launch-preferences'
import { agentDeliversDraftViaNativePrefill } from '@/lib/agent-session/messaging/paste/agent-native-draft-prefill'
import {
  agentStartupDeliveryKey,
  markAgentStartupDeliveryConsumed,
  releaseAgentStartupDeliveryConsumed
} from '@/lib/agent-session/launch/startup/agent-startup-delivery-guards'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AppState } from '../../../types'
import { commandSessionOptions } from '@/lib/agent-session/launch/startup/command-session-options'

type TabStartup = AppState['pendingStartupByTabId'][string]

/** Starts only the window runs: a saved resume until main publishes its outcome, and a window-typed startup. */
export function startupNeedsWindowSpawn(
  startup:
    | Pick<TabStartup, 'resumeSource' | 'resumeOrigin' | 'showSessionRestoredBanner' | 'delivery'>
    | null
    | undefined
): boolean {
  return Boolean(
    startup &&
    (startup.resumeSource ||
      startup.resumeOrigin ||
      startup.showSessionRestoredBanner ||
      // Typed into the pane by the window itself after the shell starts.
      startup.delivery === 'terminal-paste')
  )
}

/** The draft main pastes once its agent is ready: one the agent's launch cannot carry itself. */
function startupDraftPaste(
  startup: TabStartup | undefined
): { agent: TuiAgent; content: string } | null {
  const agent = startup?.launchAgent ?? startup?.initialAgentStatus?.agent
  // As the pane's own paste: only a launch's draft, never one the command already carries.
  return agent &&
    (startup?.launchConfig || startup?.freshAgentLaunch) &&
    startup.draftPrompt?.trim() &&
    !agentDeliversDraftViaNativePrefill(agent, false)
    ? { agent, content: startup.draftPrompt }
    : null
}

/** The OpenCode model start, which the window's own spawn sends through `createAgentSession`. */
function openCodeModelStart(startup: TabStartup): Record<string, unknown> | null {
  const launchPreferences =
    startup.launchAgent === 'opencode'
      ? toAgentLaunchPreferences(startup.sessionOptions, 'opencode')
      : undefined
  if (!launchPreferences || !Object.values(launchPreferences).some((v) => v !== undefined)) {
    return null
  }
  const prompt = startup.initialAgentStatus?.prompt ?? startup.draftPrompt
  return {
    startupAgent: 'opencode',
    ...(startup.agentArgsOverride !== undefined ? { agentArgs: startup.agentArgsOverride } : {}),
    launchPreferences,
    ...(prompt
      ? {
          startupPrompt: prompt,
          startupPromptDelivery: startup.initialAgentStatus?.prompt ? 'auto-submit' : 'draft'
        }
      : {}),
    ...(startup.trustWorktreeId ? { trustWorktreeId: startup.trustWorktreeId } : {}),
    ...(startup.resumeProviderSession
      ? { resumeProviderSession: startup.resumeProviderSession }
      : {})
  }
}

export function windowTabStartupParams(startup: TabStartup | undefined): Record<string, unknown> {
  if (!startup) {
    return {}
  }
  // View facts only: main hands them back with the terminal to the view that attaches.
  const viewFacts = startup.initialAgentStatus
    ? { initialAgentStatus: startup.initialAgentStatus }
    : {}
  const openCode = openCodeModelStart(startup)
  if (openCode) {
    return { ...openCode, ...viewFacts }
  }
  const draftPaste = startupDraftPaste(startup)
  return {
    ...viewFacts,
    ...(startup.command ? { command: startup.command } : {}),
    ...(startup.startupCommandDelivery
      ? { startupCommandDelivery: startup.startupCommandDelivery }
      : {}),
    ...(startup.env ? { env: startup.env } : {}),
    ...(startup.envToDelete ? { envToDelete: startup.envToDelete } : {}),
    ...(startup.launchConfig ? { launchConfig: startup.launchConfig } : {}),
    ...(startup.resumeProviderSession
      ? { resumeProviderSession: startup.resumeProviderSession }
      : {}),
    ...(startup.launchToken ? { launchToken: startup.launchToken } : {}),
    ...(startup.launchAgent ? { launchAgent: startup.launchAgent } : {}),
    ...(startup.trustWorktreeId ? { trustWorktreeId: startup.trustWorktreeId } : {}),
    ...(startup.agentLaunch ? { agentLaunch: startup.agentLaunch } : {}),
    ...(startup.customCliAgent ? { customCliAgent: startup.customCliAgent } : {}),
    ...commandSessionOptions(startup),
    ...(startup.telemetry ? { telemetry: startup.telemetry } : {}),
    ...(draftPaste ? { draftPaste } : {})
  }
}

function startupDelivery(
  worktreeId: string,
  tabId: string,
  startup: TabStartup | undefined
): { worktreeId: string; tabId: string; launchToken: string } | null {
  return startup?.launchToken && startupDraftPaste(startup)
    ? { worktreeId, tabId, launchToken: startup.launchToken }
    : null
}

type StartupStore = {
  getState: () => Pick<AppState, 'pendingStartupByTabId' | 'consumeTabStartupCommand'>
}

/**
 * Asked main to run this startup: a workspace create's delayed draft delivery stands down, so
 * main's paste is the only one. The startup stays in the store, where a pane that never sends it
 * keeps it for the window's own start if main declines.
 */
export function handStartupToMain(
  worktreeId: string,
  tabId: string,
  startup: TabStartup | undefined
): void {
  const delivery = startupDelivery(worktreeId, tabId, startup)
  if (delivery) {
    markAgentStartupDeliveryConsumed(agentStartupDeliveryKey(delivery))
  }
}

/** Main ran it, or may have: it leaves the store, so no later pane carries it. */
export function mainTookStartup(
  store: StartupStore,
  tabId: string,
  startup: TabStartup | undefined
): void {
  if (startup) {
    store.getState().consumeTabStartupCommand(tabId, startup)
  }
}

/** Main declined having run nothing: the window's own start delivers it, as before. */
export function startupBackToWindow(
  worktreeId: string,
  tabId: string,
  startup: TabStartup | undefined
): void {
  const delivery = startupDelivery(worktreeId, tabId, startup)
  if (delivery) {
    releaseAgentStartupDeliveryConsumed(agentStartupDeliveryKey(delivery))
  }
}
