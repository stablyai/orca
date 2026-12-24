import { automationCanonicalLaunchSetup } from '../../../shared/automations/launch/automation-canonical-launch-setup'
import { automationLaunchInputs } from '../../../shared/automations/launch/automation-launch-choices'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { launchAgentOnHost } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { reuseAutomationChat } from './automation-chat-session-reuse'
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
import { tuiAgentDisplayName } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  AutomationStartDirectoryError,
  resolveAutomationStartDirectory
} from '../../filesystem/automation-start-directory'
import { resolveLocalExistingWorkspace } from './automation-existing-workspace'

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
      error instanceof AutomationStartDirectoryError ||
      (error instanceof Error && 'code' in error && error.code === 'agent_unconfigured')
    ) {
      throw error
    }
    console.error('[automations] chat launch failed:', error)
    throw new Error(
      `${tuiAgentDisplayName(request.automation.agentId) ?? 'The agent'} could not confirm this run's prompt. Open its workspace before running again.`
    )
  }
}

async function launchChat(
  runtime: OrcaRuntimeService,
  request: AutomationChatLaunchRequest
): Promise<AutomationChatAgentLaunch> {
  const { automation, run, target, gate } = request
  let published: AutomationChatAgentLaunch | undefined
  if (automation.reuseSession && automation.workspaceId) {
    const reused = await reuseAutomationChat(runtime, request)
    if (reused) {
      return reused
    }
  }
  const views = automationLaunchInputs(
    automation.agentId,
    automationCanonicalLaunchSetup(automation)
  )
  const operationId = automationRunOperationId(run, 'fresh-launch')
  let cwd = automation.startDir ?? undefined
  if (cwd && automation.workspaceMode === 'existing') {
    const { scope } = await resolveLocalExistingWorkspace(runtime, automation, target)
    cwd = await resolveAutomationStartDirectory(scope.path, cwd, scope.connectionId)
  }
  gate.check()
  try {
    const result = await launchAgentOnHost(
      {
        agent: automation.agentId,
        operationId,
        // Structured sessions start at the workspace root.
        surface: cwd ? 'terminal' : 'chat',
        ...(cwd
          ? {
              cwd,
              automationStartDir: automation.startDir ?? undefined,
              agentArgs: views.agentArgs,
              sessionOptions: views.sessionOptions
            }
          : views.chatSessionOptions !== undefined
            ? { sessionOptions: {}, chatOptions: views.chatSessionOptions }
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
        `${tuiAgentDisplayName(automation.agentId)} started, but Orca could not confirm this run's prompt. Open the run before trying again.`,
        published ?? publishedLaunchTarget(runtime, result)
      )
    }
    return publishedLaunchTarget(runtime, result)
  } catch (error) {
    gate.check()
    if (error instanceof AutomationStartDirectoryError && error.workspaceId) {
      throw new AutomationRunLaunchError(error.message, {
        workspaceId: error.workspaceId,
        workspaceDisplayName: null,
        sessionKind: 'terminal',
        chatSessionId: null,
        terminalSessionId: null,
        terminalPaneKey: null,
        terminalPtyId: null
      })
    }
    if (
      error instanceof Error &&
      ('code' in error
        ? error.code === 'agent_session_operation_expired'
        : error.message.includes('agent_session_operation_expired'))
    ) {
      throw new AutomationRunLaunchError(
        `${tuiAgentDisplayName(automation.agentId)} could not start because this run waited too long. Run the automation again.`
      )
    }
    return automationRunAcceptedTarget(runtime, run, published, error, automation.agentId)
  }
}
