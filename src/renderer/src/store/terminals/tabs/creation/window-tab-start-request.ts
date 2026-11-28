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
import { forgetMainStartedPane, noteMainStartsPane } from './main-started-pane-view'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'

type TabStartup = AppState['pendingStartupByTabId'][string]

/** Starts only the window runs: a saved resume until main publishes its outcome (L251), and a window-typed startup. */
export function startupNeedsWindowSpawn(startup: TabStartup | undefined): boolean {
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

type StartupStore = {
  getState: () => Pick<AppState, 'pendingStartupByTabId' | 'terminalLayoutsByTabId'>
  setState: (patch: Partial<AppState>) => void
}

/**
 * Main runs this startup: it leaves the window's store at once, so a pane mounting meanwhile
 * captures nothing to spawn; its paste and status seed stand down, and a workspace create's
 * delayed draft delivery is fenced, so main's paste is the only one.
 */
export function handStartupToMain(
  store: StartupStore,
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
  if (startup && store.getState().pendingStartupByTabId[tabId] === startup) {
    store.setState({
      pendingStartupByTabId: replaceRecordEntries<TabStartup>(
        store.getState().pendingStartupByTabId,
        [[tabId, null]]
      )
    })
  }
  const delivery = startupDelivery(worktreeId, tabId, startup)
  if (delivery) {
    markAgentStartupDeliveryConsumed(agentStartupDeliveryKey(delivery))
  }
}

/** Main declined it: the startup returns to the store for the pane's own spawn, as before. */
export function takeStartupBackFromMain(
  store: StartupStore,
  worktreeId: string,
  tabId: string,
  paneKey: string,
  startup: TabStartup | undefined
): void {
  forgetMainStartedPane(paneKey)
  // Not for a tab the user closed meanwhile: nothing would ever take the startup back.
  if (startup && store.getState().terminalLayoutsByTabId[tabId]) {
    store.setState({
      pendingStartupByTabId: replaceRecordEntries(store.getState().pendingStartupByTabId, [
        [tabId, startup]
      ])
    })
  }
  const delivery = startupDelivery(worktreeId, tabId, startup)
  if (delivery) {
    releaseAgentStartupDeliveryConsumed(agentStartupDeliveryKey(delivery))
  }
}
