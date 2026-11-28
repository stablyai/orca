// Layout-owner build: the startup a window tab's `terminal.create` hands main, and its pane-side fences.
import { toAgentLaunchPreferences } from '../../../../../../shared/agent-launch/choices/agent-launch-preferences'
import { agentDeliversDraftViaNativePrefill } from '@/lib/agent-session/messaging/paste/agent-native-draft-prefill'
import {
  agentStartupDeliveryKey,
  markAgentStartupDeliveryConsumed,
  releaseAgentStartupDeliveryConsumed
} from '@/lib/agent-session/launch/startup/agent-startup-delivery-guards'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AppState } from '../../../types'
import { giveBackMainStartedPane, noteMainStartsPane } from './main-started-pane-view'

type TabStartup = AppState['pendingStartupByTabId'][string]

/** Starts only the window runs until main publishes their resume outcome: a saved resume (L251). */
export function startupNeedsWindowSpawn(startup: TabStartup | undefined): boolean {
  return Boolean(
    startup && (startup.resumeSource || startup.resumeOrigin || startup.showSessionRestoredBanner)
  )
}

/** The draft main pastes once its agent is ready: one the agent's launch cannot carry itself. */
export function startupDraftPaste(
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
  const openCode = openCodeModelStart(startup)
  if (openCode) {
    return openCode
  }
  const draftPaste = startupDraftPaste(startup)
  return {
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

/**
 * Main runs this startup: the pane's own paste and status seed stand down, and a workspace
 * create's delayed draft delivery is fenced, so main's paste is the only one.
 */
export function handStartupToMain(
  worktreeId: string,
  tabId: string,
  paneKey: string,
  startup: TabStartup | undefined
): void {
  noteMainStartsPane(paneKey, {
    ...(startup?.initialAgentStatus ? { initialAgentStatus: startup.initialAgentStatus } : {}),
    ...(startup?.launchConfig ? { launchConfig: startup.launchConfig } : {}),
    ...(startup?.launchToken ? { launchToken: startup.launchToken } : {})
  })
  const delivery = startupDelivery(worktreeId, tabId, startup)
  if (delivery) {
    markAgentStartupDeliveryConsumed(agentStartupDeliveryKey(delivery))
  }
}

/** Main declined it: the pane starts its own terminal with this startup, as before. */
export function takeStartupBackFromMain(
  worktreeId: string,
  tabId: string,
  paneKey: string,
  startup: TabStartup | undefined
): void {
  giveBackMainStartedPane(paneKey)
  const delivery = startupDelivery(worktreeId, tabId, startup)
  if (delivery) {
    releaseAgentStartupDeliveryConsumed(agentStartupDeliveryKey(delivery))
  }
}
