import { toast } from 'sonner'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { settleAgentTabLaunch } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { newAgentPromptOutcome } from '@/lib/agent-session/launch/prompt/new-agent-prompt-outcome'
import { buildAgentSessionForkPrompt } from '../../../../../shared/agent-session/conversation-context/agent-session-fork-context'
import { readTerminalContextText } from '@/lib/agent-session/context/terminal-context-text'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store/index'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { getForkAgentLaunchPlatform } from './terminal-agent-session-fork-launch-platform'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { translate } from '@/i18n/i18n'
import { planAgentSessionLaunch } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'

import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

type ForkAgentSessionFromPaneArgs = {
  pane: ManagedPane
  tabId: string
  worktreeId: string
  groupId: string | null
}

export type PreparedAgentSessionFork = {
  prompt: string | null
  paneKey: string
  agent: TuiAgent | null
  worktreeId: string
  focusSource: () => void
}

async function copyForkContext(prompt: string, focusSource: () => void): Promise<boolean> {
  try {
    await window.api.ui.writeTerminalClipboardText(prompt)
    toast.message(
      translate(
        'auto.components.terminal.pane.terminal.agent.session.fork.c00421d320',
        'Fork context copied. Launch an agent and paste it to start the fork.'
      )
    )
    focusSource()
    return true
  } catch (error) {
    toast.error(
      error instanceof Error
        ? error.message
        : translate(
            'auto.components.terminal.pane.terminal.agent.session.fork.2317900211',
            'Failed to copy fork context.'
          )
    )
    focusSource()
    return false
  }
}

export function prepareAgentSessionForkFromPane({
  pane,
  tabId,
  worktreeId
}: ForkAgentSessionFromPaneArgs): PreparedAgentSessionFork | null {
  const paneKey = makePaneKey(tabId, pane.leafId)
  const state = useAppStore.getState()
  const sourceAgent = state.agentStatusByPaneKey.get(paneKey)?.agentType
  const tabAgent = state.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.launchAgent
  const agent = isTuiAgent(sourceAgent) ? sourceAgent : (tabAgent ?? null)
  // This forks context, not the process; xterm capture works for both local and SSH panes.
  const prompt = buildAgentSessionForkPrompt({
    capturedText: readTerminalContextText(pane.terminal),
    sourceLabel: paneKey,
    agentLabel: agent
  })

  return {
    prompt,
    paneKey,
    agent,
    worktreeId,
    focusSource: () => pane.terminal.focus()
  }
}

export async function copyAgentSessionForkContext(
  fork: PreparedAgentSessionFork
): Promise<boolean> {
  return fork.prompt ? copyForkContext(fork.prompt, fork.focusSource) : false
}

export async function launchTerminalTranscriptFork(
  fork: PreparedAgentSessionFork,
  sourceRepo: Repo,
  child: Worktree
): Promise<void> {
  const forkWorktreeId = child.id
  if (!fork.prompt) {
    return
  }
  if (!fork.agent) {
    activateAndRevealWorktree(forkWorktreeId, { sidebarRevealBehavior: 'auto' })
    await copyAgentSessionForkContext(fork)
    return
  }
  const state = useAppStore.getState()
  const sourceProjectRuntime = getLocalProjectExecutionRuntimeContext(state, child.id)
  const agentSessionLaunchPlan = planAgentSessionLaunch(useAppStore.getState(), {
    requestId: createNonSecureContextUuid(),
    agent: fork.agent,
    workspace: { kind: 'git-worktree', worktreeId: forkWorktreeId },
    prompt: fork.prompt,
    promptDelivery: 'draft'
  })
  const launchPlatform = getForkAgentLaunchPlatform({
    repo: sourceRepo,
    worktreePath: child.path,
    projectRuntime: sourceProjectRuntime
  })
  const result = launchAgentInNewTabWithOutcome({
    agent: fork.agent,
    worktreeId: forkWorktreeId,
    prompt: fork.prompt,
    promptDelivery: 'draft',
    launchSource: 'terminal_context_menu',
    agentSessionLaunchPlan,
    // The launcher opens the fork surface; revealing must not seed a sibling shell.
    beforeSurfaceOpen: () =>
      activateAndRevealWorktree(forkWorktreeId, {
        sidebarRevealBehavior: 'auto',
        providesInitialSurface: true
      }) !== false,
    ...(launchPlatform ? { launchPlatform } : {})
  })
  const settled = await settleAgentTabLaunch(result)
  const delivery =
    (result && !('refused' in result) ? result.promptDeliveryResult : undefined) ??
    (settled.kind === 'structured' ? settled.promptDeliveryResult : undefined)
  if (
    (settled.kind !== 'terminal' && settled.kind !== 'structured') ||
    (delivery && !(await newAgentPromptOutcome({ delivery })).delivered)
  ) {
    activateAndRevealWorktree(forkWorktreeId, { sidebarRevealBehavior: 'auto' })
    await copyAgentSessionForkContext(fork)
  }
}
