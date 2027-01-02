import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { automationCanonicalLaunchSetup } from '#shared/automations/launch/automation-canonical-launch-setup'
import {
  automationArgumentChoices,
  automationLaunchInputs
} from '#shared/automations/launch/automation-launch-choices'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { automationRunCodedError } from '#shared/automations/history/automation-run-failure-copy'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { launchAgentOnHost } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { AgentLaunchStructuredSessionRefusedError } from '../../agent-launch/agent-launch-surface-factories'
import { AgentLaunchSurfaceUnavailableError } from '../../agent-launch/agent-launch-surface-refusal'
import { wireRefusalFailureCode } from '../../bots/turns/bot-turn-failure-fields'
import { reuseAutomationChat } from './automation-chat-session-reuse'
import { resolveLocalExistingWorkspace } from './automation-existing-workspace'
import { AutomationLaunchWithdrawnError, type AutomationLaunchGate } from './automation-launch-gate'
import { buildHeadlessAutomationWorkspaceNaming } from './automation-workspace-create'
import type { AutomationRepoRunTarget } from '../ownership/run-target-resolution'
import { AutomationRunLaunchError, type AutomationLaunch } from './automation-launch'
import {
  publishedLaunchTarget,
  enrichAutomationRunTarget,
  automationRunAcceptedTarget
} from './automation-agent-run-result'
import { automationRunOperationId, AUTOMATION_AGENT_CALLER } from './automation-run-operation'
import { createAutomationDispatchToken } from '../ownership/dispatch-tokens'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  accessRank,
  isAgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-values'
import {
  agentArgsSetPermission,
  PERMISSION_LAUNCH_GRAMMARS
} from '#shared/agent-launch/permissions/agent-permission-args'
import { tokenizeStartupCommand } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { allowedAgentPermission } from '#shared/agent-launch/permissions/agent-full-access-policy'
import {
  resolveAgentPermission,
  agentPermissionHasTerminalChoice,
  type AgentPermissionChoice
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'

export type AutomationChatAgentLaunch = AutomationLaunch & {
  terminalHandle: string | null
}

export type AutomationChatLaunchRequest = {
  automation: Automation
  run: Pick<AutomationRun, 'id' | 'title' | 'scheduledFor' | 'createdAt'>
  target: AutomationRepoRunTarget
  runs: readonly AutomationRun[]
  gate: AutomationLaunchGate
}

export async function launchAutomationChatAgent(
  runtime: OrcaRuntimeService,
  request: AutomationChatLaunchRequest
): Promise<AutomationChatAgentLaunch> {
  if (request.automation.workspaceMode === 'existing') {
    await resolveLocalExistingWorkspace(runtime, request.automation, request.target)
  }
  try {
    const accepted = await launchChat(runtime, request)
    // Display lookups after this never fail a run whose prompt the agent took.
    request.gate.accept({ ...accepted })
    return await enrichAutomationRunTarget(runtime, accepted)
  } catch (error) {
    // A disabled agent refuses before anything starts, so its own words say what to change.
    if (
      error instanceof AutomationLaunchWithdrawnError ||
      error instanceof AutomationRunLaunchError ||
      (error instanceof Error && 'code' in error && error.code === 'agent_unconfigured')
    ) {
      throw error
    }
    console.error('[automations] chat launch failed:', error)
    const refusal =
      error instanceof AgentLaunchSurfaceUnavailableError ||
      error instanceof AgentLaunchStructuredSessionRefusedError
        ? error.refusal
        : undefined
    const errorCode = refusal
      ? wireRefusalFailureCode(refusal)
      : error instanceof AgentLaunchSurfaceUnavailableError &&
          (error.reason === 'chat_runtime_not_installed' || error.reason === 'agent_cli_too_old')
        ? 'agentInstallOrConfig'
        : undefined
    throw new AutomationRunLaunchError({
      error: `${tuiAgentDisplayName(request.automation.agentId) ?? 'The agent'} could not confirm this run's prompt. Open its workspace before running again.`,
      ...(errorCode ? { errorCode } : {})
    })
  }
}

/** What a terminal opened instead of the chat keeps: its permission, unless Settings allows less. */
export function terminalFallbackOptions(
  agent: TuiAgent,
  askedPermission: AgentPermissionChoice | undefined,
  settings: AgentLaunchProfileSettings & Partial<Pick<GlobalSettings, 'agentCmdOverrides'>>
): Record<string, string> {
  const asked = allowedAgentPermission(askedPermission)
  // Match the chat leg for agents without a terminal Don't ask flag instead of leaving Settings in charge.
  const terminalAsked =
    asked === 'dont-ask' && !agentPermissionHasTerminalChoice(agent, 'dont-ask') ? 'ask' : asked
  const command = settings.agentCmdOverrides?.[agent] ?? ''
  // A command that sets its own permission, or cannot be read, would refuse the launch.
  if (
    !terminalAsked ||
    agentArgsSetPermission(agent, command) ||
    !PERMISSION_LAUNCH_GRAMMARS.every((shell) => tokenizeStartupCommand(command, shell).ok)
  ) {
    return {}
  }
  const configured = allowedAgentPermission(resolveAgentPermission(agent, settings).choice)
  // `own` has no rank: it can grant anything, so only Full access surely covers it.
  const withinSettings =
    configured === 'full-access' ||
    (isAgentChatPermissionMode(terminalAsked) &&
      isAgentChatPermissionMode(configured) &&
      accessRank(terminalAsked) <= accessRank(configured))
  // Permission flags in the user's Arguments replace the Settings choice.
  const argumentsDecide = agentArgsSetPermission(agent, settings.agentDefaultArgs?.[agent])
  return terminalAsked === 'ask' ||
    terminalAsked === 'dont-ask' ||
    (withinSettings && !argumentsDecide)
    ? { permissionMode: terminalAsked }
    : {}
}

async function launchChat(
  runtime: OrcaRuntimeService,
  request: AutomationChatLaunchRequest
): Promise<AutomationChatAgentLaunch> {
  const { automation, run, target, gate } = request
  if (!isTuiAgent(automation.agentId)) {
    throw new Error(`Unsupported automation agent "${automation.agentId}".`)
  }
  const agent = automation.agentId
  let published: AutomationChatAgentLaunch | undefined
  if (automation.reuseSession && automation.workspaceId) {
    const reused = await reuseAutomationChat(runtime, request)
    if (reused) {
      return reused
    }
  }
  const setup = automationCanonicalLaunchSetup(automation)
  const views = automationLaunchInputs(agent, setup)
  const operationId = automationRunOperationId(run, 'fresh-launch')
  gate.check()
  try {
    const result = await launchAgentOnHost(
      {
        agent,
        operationId,
        surface: 'chat',
        ...(views.chatSessionOptions !== undefined
          ? {
              sessionOptions: terminalFallbackOptions(
                automation.agentId,
                // Not from chatSessionOptions: a chat may lack a mode the terminal has (Cursor's Auto).
                automationArgumentChoices(automation.agentId, setup.agentArgs ?? '').sourceChoices
                  .permissionMode ?? setup.launchPreferences?.permissionMode,
                runtime.parts.host.requireStore().getSettings()
              ),
              chatOptions: views.chatSessionOptions
            }
          : {}),
        presentation: 'background',
        prompt: { text: automation.prompt, delivery: 'submit' },
        target:
          automation.workspaceMode === 'existing'
            ? { kind: 'existing', worktree: `id:${automation.workspaceId}` }
            : {
                kind: 'create-worktree',
                create: {
                  repo: `id:${target.repo.id}`,
                  repoHostId: getRepoExecutionHostId(target.repo),
                  ...buildHeadlessAutomationWorkspaceNaming(run, target.repo),
                  ...(automation.baseBranch ? { baseBranch: automation.baseBranch } : {}),
                  setupDecision: automation.setupDecision ?? 'skip',
                  ...(automation.setupTrustHash
                    ? { approvedSetupHash: automation.setupTrustHash }
                    : {}),
                  activate: false,
                  automationProvenanceRequest: {
                    automationId: automation.id,
                    automationRunId: run.id,
                    dispatchToken: createAutomationDispatchToken(automation.id, run.id),
                    createRequestId: operationId
                  }
                }
              }
      },
      { runtime, caller: AUTOMATION_AGENT_CALLER },
      {
        onSurfacePublished: (surface) => {
          published = publishedLaunchTarget(runtime, surface)
        },
        signal: gate.signal
      }
    )
    if (result.prompt?.outcome !== 'journaled' && result.prompt?.outcome !== 'handed-to-terminal') {
      throw new AutomationRunLaunchError(
        automationRunCodedError(
          'chatPromptUnconfirmed',
          `${tuiAgentDisplayName(automation.agentId)} started, but Orca could not confirm this run's prompt. Open the run before trying again.`
        ),
        published ?? publishedLaunchTarget(runtime, result)
      )
    }
    return publishedLaunchTarget(runtime, result)
  } catch (error) {
    gate.check()
    if (
      error instanceof Error &&
      ('code' in error
        ? error.code === 'agent_session_operation_expired'
        : error.message.includes('agent_session_operation_expired'))
    ) {
      throw new AutomationRunLaunchError({
        error: `${tuiAgentDisplayName(automation.agentId)} could not start because this run waited too long. Run the automation again.`,
        // The words can match any text that holds the marker; the code needs the marker itself.
        ...('code' in error || error.message === 'agent_session_operation_expired'
          ? { errorCode: 'chatStartExpired' }
          : {})
      })
    }
    return automationRunAcceptedTarget(runtime, run, published, error, automation.agentId)
  }
}
