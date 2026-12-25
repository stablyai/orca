import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { settleAgentTabLaunch } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { newAgentPromptOutcome } from '@/lib/agent-session/launch/prompt/new-agent-prompt-outcome'
import { planAgentSessionLaunch } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { launchAiVaultSessionInNewTab } from '@/lib/agent-session/resume/history/launch-ai-vault-session'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { mountCreatedWorktreeStartupTabsInBackground } from '@/lib/workspace/creation/worktree-creation-background-mount'
import { useAppStore } from '@/store/index'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { AiVaultAgent } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultResumeStartup } from '../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { OwnershipSessionForkLaunchPayload } from '../../../../../shared/window-ownership/window-ownership-agent-launch'

export async function copyForkContext(prompt: string, focusSource: () => void): Promise<boolean> {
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
      translate(
        'auto.components.terminal.pane.terminal.agent.session.fork.2317900211',
        'Failed to copy fork context.'
      ),
      { description: describeClipboardWriteFailure(error) }
    )
    focusSource()
    return false
  }
}

/** Single launch path for a forked session — called locally (`activate: true`) and in the owner window (`activate: false`). */
export function launchSessionForkInWindow(args: {
  readonly requestId: string
  readonly worktreeId: string
  readonly executionHostId?: ExecutionHostId
  readonly agent: TuiAgent
  readonly prompt: string
  readonly launchPlatform?: NodeJS.Platform
  readonly activate: boolean
  readonly focusSource?: () => void
}): { readonly accepted: boolean; readonly completion: Promise<boolean> } {
  const agentSessionLaunchPlan = planAgentSessionLaunch(useAppStore.getState(), {
    requestId: args.requestId,
    agent: args.agent,
    workspace: { kind: 'git-worktree', worktreeId: args.worktreeId },
    ...(args.executionHostId ? { executionHostId: args.executionHostId } : {}),
    prompt: args.prompt,
    promptDelivery: 'draft'
  })
  const result = launchAgentInNewTabWithOutcome({
    agent: args.agent,
    worktreeId: args.worktreeId,
    prompt: args.prompt,
    promptDelivery: 'draft',
    launchSource: 'terminal_context_menu',
    agentSessionLaunchPlan,
    ...(args.activate
      ? {
          // The launcher opens the fork surface; revealing must not seed a sibling shell.
          beforeSurfaceOpen: () =>
            activateAndRevealWorktree(args.worktreeId, {
              sidebarRevealBehavior: 'auto',
              providesInitialSurface: true
            }) !== false
        }
      : {}),
    ...(args.launchPlatform ? { launchPlatform: args.launchPlatform } : {})
  })
  if (!args.activate) {
    mountCreatedWorktreeStartupTabsInBackground(args.worktreeId)
  }
  const accepted = Boolean(result && !('refused' in result))
  if (!accepted && !args.activate) {
    return { accepted: false, completion: Promise.resolve(false) }
  }
  const completion = (async (): Promise<boolean> => {
    const settled = await settleAgentTabLaunch(result)
    const delivery =
      (result && !('refused' in result) ? result.promptDeliveryResult : undefined) ??
      (settled.kind === 'structured' ? settled.promptDeliveryResult : undefined)
    if (
      (settled.kind !== 'terminal' && settled.kind !== 'structured') ||
      (delivery && !(await newAgentPromptOutcome({ delivery })).delivered)
    ) {
      if (args.activate) {
        activateAndRevealWorktree(args.worktreeId, { sidebarRevealBehavior: 'auto' })
      }
      return copyForkContext(args.prompt, args.focusSource ?? (() => {}))
    }
    return true
  })()
  return { accepted, completion }
}

/** Runs the CLI's own fork of a conversation; rejects when its host opens no terminal. */
export async function launchCliForkInWindow(args: {
  readonly worktreeId: string
  readonly agent: AiVaultAgent
  readonly startup: AiVaultResumeStartup
  readonly activate: boolean
}): Promise<void> {
  const launch = launchAiVaultSessionInNewTab({
    ...args.startup,
    agent: args.agent,
    worktreeId: args.worktreeId,
    ...(args.activate ? {} : { deferWorkspaceSelection: true })
  })
  if (launch.tabId === null) {
    const outcome = await launch.runtimeLaunch
    if (outcome.status === 'failed') {
      throw new Error(outcome.message)
    }
  } else if (!args.activate) {
    mountCreatedWorktreeStartupTabsInBackground(args.worktreeId)
  }
}

/** Opens a fork created by another window, leaving this window's current view alone. */
export async function launchSessionForkFromCrossWindowPayload(
  requestId: string,
  worktreeId: string,
  hostId: ExecutionHostId,
  payload: OwnershipSessionForkLaunchPayload
): Promise<{ readonly ok: boolean }> {
  const { conversation, setup, defaultTabs } = payload
  if (setup || defaultTabs) {
    ensureWorktreeHasInitialTerminal(
      useAppStore.getState(),
      worktreeId,
      undefined,
      setup,
      undefined,
      defaultTabs,
      { executionHostId: hostId, callerProvidesSurface: true, activateCreatedTabs: false }
    )
    mountCreatedWorktreeStartupTabsInBackground(worktreeId)
  }
  if (conversation.kind === 'cli-fork') {
    const { agent, startup } = conversation
    await launchCliForkInWindow({ worktreeId, agent, startup, activate: false })
    return { ok: true }
  }
  const { accepted } = launchSessionForkInWindow({
    requestId,
    worktreeId,
    executionHostId: hostId,
    agent: conversation.agent,
    prompt: conversation.prompt,
    launchPlatform: conversation.launchPlatform,
    activate: false
  })
  return { ok: accepted }
}
