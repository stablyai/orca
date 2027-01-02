import { automationTerminalLaunchInputs } from '#shared/automations/launch/automation-launch-setup'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
// Automations observe PTYs, so launch terminal agents regardless of the chat default.

import type { AgentLaunchSurfaceExecution } from '../../agent-launch/agent-launch-execution'
import { openAgentLaunch } from '../../agent-launch/agent-launch-executor'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { errorMessage } from '#shared/errors/error-message'
import { automationRunCodedError } from '#shared/automations/history/automation-run-failure-copy'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { isOperatorClosedTerminalError } from '../../runtime/terminal/wait/terminal-wait-results'
import { AutomationRunLaunchError, type AutomationLaunch } from './automation-launch'
import { requireWorkspaceId, resolveLocalExistingWorkspace } from './automation-existing-workspace'
import { sendToReusableSession } from './automation-terminal-reuse'
import { buildAutomationWorktreeCreateArgs } from './automation-workspace-create'
import type { AutomationLaunchGate } from './automation-launch-gate'
import type { AutomationRepoRunTarget } from '../ownership/run-target-resolution'

const TERMINAL_ONLY_MESSAGE = 'An automation starts a terminal agent only.'

type LaunchedTerminal = {
  handle: string
  tabId?: string | null
  paneKey?: string | null
  ptyId?: string | null
}

export type AutomationTerminalAgentLaunch = Omit<AutomationLaunch, 'completion'> & {
  terminalHandle: string
}

export async function launchAutomationTerminalAgent(
  runtime: OrcaRuntimeService,
  request: {
    automation: Automation
    run: Pick<AutomationRun, 'id' | 'title' | 'scheduledFor' | 'trigger'>
    target: AutomationRepoRunTarget
    runs: readonly AutomationRun[]
    gate: AutomationLaunchGate
  }
): Promise<AutomationTerminalAgentLaunch> {
  const { automation, run, target, gate } = request
  if (!isTuiAgent(automation.agentId)) {
    throw new Error(`Unsupported terminal automation agent "${automation.agentId}".`)
  }
  const agent = automation.agentId
  const selectedTarget =
    automation.workspaceMode === 'existing'
      ? await resolveLocalExistingWorkspace(runtime, automation, target)
      : undefined
  const selectedWorkspace = selectedTarget?.managedWorktree
  // The startup plan trims the prompt for every agent; a blank one launches the agent bare.
  const text = automation.prompt?.trim()
  if (automation.reuseSession && automation.workspaceMode === 'existing' && text) {
    const reused = await sendToReusableSession(
      runtime,
      { ...request, text },
      selectedWorkspace?.displayName ?? null,
      selectedWorkspace?.hostId ?? getRepoExecutionHostId(target.repo)
    )
    if (reused) {
      return reused
    }
  }
  const execution: AgentLaunchSurfaceExecution = {
    runtime,
    signal: gate.signal,
    intent: {
      agent,
      // The workspace factory supplies create arguments from the automation.
      target:
        automation.workspaceMode === 'new_per_run'
          ? { kind: 'create-worktree', create: {} }
          : { kind: 'existing', worktree: requireWorkspaceId(automation) },
      ...(text ? { prompt: { text, delivery: 'submit' as const } } : {})
    },
    terminalOnly: true,
    workspaces: {
      createWorktree: async ({ startupAgent, startupPrompt }) => {
        gate.check()
        if (startupAgent === undefined) {
          throw new Error(TERMINAL_ONLY_MESSAGE)
        }
        const { startupPrompt: _prompt, ...create } = buildAutomationWorktreeCreateArgs({
          automation,
          run,
          repo: target.repo
        })
        let startupTerminalCreation: RuntimeTerminalCreate | undefined
        let promptRodeLaunchCommand = false
        const created = await runtime.parts.workspaceCreation.createManagedWorktree({
          onStartupTerminalCreated: (terminal) => {
            startupTerminalCreation = terminal
          },
          ...create,
          signal: gate.signal,
          startupAgent,
          ...(startupPrompt
            ? {
                startupPrompt,
                startupPromptCarry: 'force-line' as const,
                onStartupPromptCarry: (carried: boolean) => {
                  promptRodeLaunchCommand = carried
                }
              }
            : {})
        })
        const startup = created.startupTerminal
        if (!startup?.handle) {
          const failure = automationRunCodedError(
            'terminalStartupFailed',
            created.warning || 'Automation workspace was created, but no agent terminal started.'
          )
          // A terminal that started before a later startup step failed still belongs to the run.
          throw new AutomationRunLaunchError(
            failure,
            startupTerminalCreation
              ? runTargetOf(
                  startupTerminalCreation,
                  created.worktree.id,
                  created.worktree.displayName ?? null
                )
              : undefined
          )
        }
        return {
          worktreeId: created.worktree.id,
          startupTerminalHandle: startup.handle,
          startupTerminalCreation,
          ...(startup.paneKey ? { startupTerminalPaneKey: startup.paneKey } : {}),
          // force-line keeps long prompts on the launch command; one it cannot carry is pasted after start.
          ...(promptRodeLaunchCommand ? { promptRodeLaunchCommand } : {})
        }
      }
    },
    surfaces: {
      createStructuredSession: () => {
        throw new Error(TERMINAL_ONLY_MESSAGE)
      },
      createTerminalAgent: async ({ worktreeId, startupPrompt }) => {
        gate.check()
        const resolved = selectedWorkspace
        if (!resolved) {
          throw new Error('The target workspace is no longer available.')
        }
        let promptRodeLaunchCommand = false
        const launched = await runtime.parts.launches.launchAgentTerminal(
          `id:${worktreeId}`,
          {
            agent,
            prompt: startupPrompt ?? '',
            title: run.title,
            suppressStartupUpdatePrompt: true,
            ...automationTerminalLaunchInputs(automation),
            // Run now is the user's act and may start a stopped WSL distro; a scheduled run never does.
            ...(run.trigger === 'scheduled' ? {} : { wslUserAct: true as const }),
            surfaceOwner: false,
            signal: gate.signal,
            onBeforeProviderSpawn: gate.begin,
            onStartupPromptCarry: (carried) => {
              promptRodeLaunchCommand = carried
            }
          },
          {
            worktree: resolved,
            repo: target.repo,
            folderWorkspace: selectedTarget?.scope.folderWorkspace ?? undefined
          }
        )
        return {
          handle: launched.handle,
          terminalCreation: launched,
          ...(launched.paneKey ? { paneKey: launched.paneKey } : {}),
          // An uncarried prompt is pasted by deliverTerminalPrompt, whose result the run records.
          ...(promptRodeLaunchCommand ? { promptRodeLaunchCommand } : {})
        }
      },
      deliverTerminalPrompt: ({ handle, prompt, terminalCreation }) => {
        gate.check()
        return runtime.parts.startupPrompts.deliverStartupFollowup(
          handle,
          { agent, prompt: prompt.text },
          { terminalCreation, signal: gate.signal }
        )
      }
    }
  }
  const opened = await openAgentLaunch(execution)
  const { outcome, worktreeId } = opened.surface
  if (outcome.kind !== 'terminal') {
    throw new Error(TERMINAL_ONLY_MESSAGE)
  }
  return {
    ...runTargetOf(
      { paneKey: outcome.paneKey, ...opened.terminalCreation, handle: outcome.handle },
      worktreeId,
      selectedWorkspace?.displayName ?? null
    ),
    delivery: opened.settlement.then((settled) => {
      if (settled.status === 'rejected') {
        return automationRunCodedError(
          isOperatorClosedTerminalError(settled.reason)
            ? 'terminalClosedByUser'
            : 'terminalDeliveryFailed',
          errorMessage(settled.reason)
        )
      }
      if (settled.value.prompt?.outcome === 'not-delivered') {
        return automationRunCodedError(
          'terminalPromptNotDelivered',
          `${tuiAgentDisplayName(agent)} started, but Orca could not send this run's prompt.`
        )
      }
      return { error: null }
    })
  }
}

/** A null display name lets the run store resolve it from the workspace's metadata. */
function runTargetOf(
  terminal: LaunchedTerminal,
  workspaceId: string,
  workspaceDisplayName: string | null
): AutomationTerminalAgentLaunch {
  return {
    workspaceId,
    workspaceDisplayName,
    terminalHandle: terminal.handle,
    terminalSessionId: terminal.tabId ?? null,
    terminalPaneKey: terminal.paneKey ?? null,
    terminalPtyId: terminal.ptyId ?? null
  }
}
