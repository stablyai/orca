import { useAppStore } from '@/store/index'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentToAgentKind } from '../../../../../../shared/agent-status/identity/agent-kind'
import {
  getKnownExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getSavedTerminalSessionName } from '@/lib/agent-session/history/session-names/terminal-session-names'
import { setWebRuntimeTabProps } from '@/runtime/hosted-terminals/actions/web-runtime-tab-properties'
import { createWebRuntimeSessionTerminal } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import {
  generatedSessionTitle,
  isAiVaultTitleAgent,
  type AiVaultSessionTitle
} from '../../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import { isKnownHarnessInjectedUserTurnText } from '../../../../../../shared/agent-session/journal/harness-injected-user-turns'
import type { AiVaultAgent } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TabSplitDirection } from '@/store/slices/tabs/tabs-slice-contract'
import type { WebRuntimeTerminalCreateOutcome } from '@/runtime/hosted-terminals/creation/terminal-create-contracts'

export type LaunchAiVaultSessionInNewTabResult =
  | { tabId: string }
  | { tabId: null; runtimeLaunch: Promise<WebRuntimeTerminalCreateOutcome> }

type ResumeArgs = {
  deferWorkspaceSelection?: boolean
  agent: AiVaultAgent
  worktreeId: string
  command: string
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  launchConfig?: SleepingAgentLaunchConfig
  providerSession?: AgentProviderSessionMetadata
  targetGroupId?: string
  splitDirection?: TabSplitDirection
  /** Set when the agent starts a new conversation from a transcript instead of resuming one. */
  prompt?: string
  aiVaultTitle?: Pick<AiVaultSessionTitle, 'title' | 'kind'>
}

function initialAiVaultTitleForResume(args: ResumeArgs): AiVaultSessionTitle | null {
  const sessionId = args.providerSession?.id?.trim()
  const title = args.aiVaultTitle?.title.trim()
  if (!isAiVaultTitleAgent(args.agent) || !sessionId || !title) {
    return null
  }
  if (title === generatedSessionTitle(args.agent, sessionId)) {
    return null
  }
  if (args.agent === 'claude' && isKnownHarnessInjectedUserTurnText(title)) {
    return null
  }
  return {
    agent: args.agent,
    sessionId,
    title,
    ...(args.aiVaultTitle?.kind ? { kind: args.aiVaultTitle.kind } : {})
  }
}

export function launchAiVaultSessionInNewTab(args: ResumeArgs): LaunchAiVaultSessionInNewTabResult {
  const store = useAppStore.getState()
  const savedName = savedNameForResume(store, args)
  // Why both paths split: the runtime path used to return first and drop the split (#22791).
  const split =
    args.splitDirection && args.targetGroupId
      ? { sourceGroupId: args.targetGroupId, splitDirection: args.splitDirection }
      : undefined
  const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(store, args.worktreeId)
  if (isWebRuntimeSessionActive(runtimeEnvironmentId)) {
    // Why an empty group first: the paired host creates the tab after a round trip.
    const splitGroupId = split
      ? store.createEmptySplitGroup(args.worktreeId, split.sourceGroupId, split.splitDirection)
      : null
    const targetGroupId = splitGroupId ?? args.targetGroupId
    const runtimeLaunch = createWebRuntimeSessionTerminal(
      {
        worktreeId: args.worktreeId,
        environmentId: runtimeEnvironmentId,
        ...(targetGroupId ? { targetGroupId } : {}),
        ...(args.prompt ? { prompt: args.prompt } : { agentSessionKind: 'resume' as const }),
        ...(isTuiAgent(args.agent) ? { launchAgent: args.agent } : {}),
        command: args.command,
        ...(args.cwd ? { cwd: args.cwd } : {}),
        ...(args.env ? { env: args.env } : {}),
        ...(args.envToDelete ? { envToDelete: args.envToDelete } : {}),
        ...(args.launchConfig ? { launchConfig: args.launchConfig } : {}),
        ...(args.providerSession ? { providerSession: args.providerSession } : {}),
        ...(args.deferWorkspaceSelection ? { selectWorktree: false } : {}),
        activate: true
      },
      // Every resume here is a person's (a vault launch, a drop, a fork): it may wake its host.
      { notifyFailure: false, userAct: true }
    )
    const observedRuntimeLaunch = runtimeLaunch.then((outcome) => {
      if (outcome.status === 'created') {
        if (savedName && outcome.mirroredTabId) {
          // The mirrored tab may not be here yet; name it on its host, which republishes the name.
          setWebRuntimeTabProps({
            worktreeId: args.worktreeId,
            tabId: outcome.mirroredTabId,
            customTitle: savedName
          })
        }
        useAppStore.getState().setActiveTabType('terminal', args.worktreeId)
      } else if (splitGroupId) {
        // A refused or failed drop must not leave a blank pane behind.
        useAppStore.getState().closeEmptyGroup(args.worktreeId, splitGroupId)
      }
      return outcome
    })
    return { tabId: null, runtimeLaunch: observedRuntimeLaunch }
  }

  const launchAgent = isTuiAgent(args.agent) ? args.agent : undefined
  const tab = store.createTab(args.worktreeId, args.targetGroupId, undefined, {
    ...(launchAgent ? { launchAgent } : {}),
    ...(split ? { split } : {}),
    ...(args.cwd ? { startupCwd: args.cwd } : {}),
    pendingStartup: {
      command: args.command,
      ...(args.env ? { env: args.env } : {}),
      ...(args.envToDelete ? { envToDelete: args.envToDelete } : {}),
      ...(args.launchConfig ? { launchConfig: args.launchConfig } : {}),
      ...(launchAgent && (args.launchConfig || launchAgent === 'mistral-vibe')
        ? { launchAgent }
        : {}),
      ...(args.providerSession ? { resumeProviderSession: args.providerSession } : {}),
      ...(launchAgent
        ? {
            telemetry: {
              agent_kind: tuiAgentToAgentKind(launchAgent),
              launch_source: 'sidebar',
              request_kind: 'resume'
            }
          }
        : {})
    }
  })
  const initialAiVaultTitle = initialAiVaultTitleForResume(args)
  if (initialAiVaultTitle) {
    store.setAiVaultTabTitle(tab.id, initialAiVaultTitle)
  }
  if (savedName) {
    store.setTabCustomTitle(tab.id, savedName, { recordInteraction: false })
  }
  store.setActiveTabType('terminal', args.worktreeId)

  persistAgentLaunchTabOrder(args.worktreeId, tab.id)

  return { tabId: tab.id }
}

/** A resumed session reopens under the name its tab had (forks carry no provider session, so a
 *  copy is never named after its source). The tab takes over the saved name once it shows it. */
function savedNameForResume(
  state: ReturnType<typeof useAppStore.getState>,
  args: {
    agent: AiVaultAgent
    worktreeId: string
    providerSession?: AgentProviderSessionMetadata
  }
): string | null {
  const sessionId = args.providerSession?.id
  const executionHostId = getKnownExecutionHostIdForWorktree(state, args.worktreeId)
  return sessionId && executionHostId
    ? getSavedTerminalSessionName(executionHostId, args.agent, sessionId)
    : null
}
