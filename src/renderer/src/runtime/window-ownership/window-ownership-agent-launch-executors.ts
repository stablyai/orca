import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { settleAgentTabLaunch } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { newAgentPromptOutcome } from '@/lib/agent-session/launch/prompt/new-agent-prompt-outcome'
import {
  adoptAgentSessionLaunchVerdict,
  planAgentSessionLaunch
} from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import { buildDirectWorkItemStartupOpts } from '@/lib/workspace/creation/work-item/launch-work-item-direct-agent'
import {
  beginDirectWorkItemStructuredLaunch,
  finishDirectWorkItemPrompt
} from '@/lib/workspace/creation/work-item/launch-work-item-direct-agent-routing'
import { mountCreatedWorktreeStartupTabsInBackground } from '@/lib/workspace/creation/worktree-creation-background-mount'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  OwnershipAgentLaunchRequest,
  OwnershipSessionForkLaunchPayload,
  OwnershipWorkItemDirectLaunchPayload
} from '../../../../shared/window-ownership/window-ownership-contracts'
import {
  executeWorktreeCreationLaunch,
  type OwnerLaunchExecutionOutcome
} from './window-ownership-worktree-creation-launch-executor'

export type { OwnerLaunchExecutionOutcome }

function executeWorkItemDirectLaunch(
  requestId: string,
  worktreeId: string,
  hostId: ExecutionHostId,
  payload: OwnershipWorkItemDirectLaunchPayload
): OwnerLaunchExecutionOutcome {
  if (payload.route === 'structured-native-chat') {
    const plan = adoptAgentSessionLaunchVerdict({
      route: 'structured-native-chat',
      requestId,
      agent: payload.agent,
      worktreeId,
      ...(payload.executionHostId ? { executionHostId: payload.executionHostId } : {}),
      ...(payload.requestedSurface ? { requestedSurface: payload.requestedSurface } : {}),
      ...(payload.launchOptions ? { launchOptions: payload.launchOptions } : {}),
      ...(payload.chatLaunchOptions !== undefined
        ? { chatLaunchOptions: payload.chatLaunchOptions }
        : {}),
      prompt: payload.prompt,
      promptDelivery: payload.promptDelivery
    })
    const structured = beginDirectWorkItemStructuredLaunch({
      plan,
      primaryTabId: null,
      beforeOpen: () => true,
      declinedTerminal: {
        ...(payload.agentArgs !== undefined ? { agentArgs: payload.agentArgs } : {}),
        ...(payload.sessionOptionsYieldToAgentArgs ? { sessionOptionsYieldToAgentArgs: true } : {}),
        ...(payload.launchPlatform ? { launchPlatform: payload.launchPlatform } : {}),
        launchSource: payload.launchSource
      }
    })
    if (!structured.completed) {
      return {
        ok: false,
        message: translate(
          'ownership.launchAgent.sessionOpenFailed',
          'Could not open the agent session.'
        )
      }
    }
    return { ok: true }
  }

  const startupPlan = payload.startupPlan ?? null
  const draftLaunchedNatively = payload.draftLaunchedNatively === true
  const { startup } = buildDirectWorkItemStartupOpts(
    payload.agent,
    startupPlan,
    payload.launchSource,
    {
      ...(payload.agentArgs !== undefined ? { agentArgs: payload.agentArgs } : {}),
      ...(payload.actionAgentArgs !== undefined
        ? { actionAgentArgs: payload.actionAgentArgs }
        : {}),
      ...(payload.sessionOptions ? { sessionOptions: payload.sessionOptions } : {}),
      prompt: payload.prompt,
      promptDelivery: payload.promptDelivery,
      legacy: () => ({
        startupPlan,
        pasteDraftAfterLaunch: draftLaunchedNatively ? null : payload.prompt,
        submitPastedPrompt: payload.promptDelivery !== 'draft'
      })
    }
  )
  const primaryTabId = ensureWorktreeHasInitialTerminal(
    useAppStore.getState(),
    worktreeId,
    startup,
    payload.setup,
    undefined,
    payload.defaultTabs,
    {
      executionHostId: hostId,
      callerProvidesSurface: true,
      ...(startup ? { createNewTerminalForStartup: true } : {})
    }
  )
  mountCreatedWorktreeStartupTabsInBackground(worktreeId)
  const startupAccepted = payload.isEnvironmentTarget
    ? ensureWebRuntimeWorktreeTerminalAfterWake(worktreeId, {
        startup,
        agent: payload.agent,
        activate: false,
        unknownHostCountIsEmpty: true
      })
    : false
  if (!primaryTabId && !startupAccepted) {
    return {
      ok: false,
      message: translate(
        'ownership.launchAgent.terminalCreateFailed',
        'Could not create the agent terminal.'
      )
    }
  }
  if (!payload.isEnvironmentTarget) {
    finishDirectWorkItemPrompt({
      primaryTabId,
      effectiveAgent: payload.agent,
      promptDelivery: payload.promptDelivery,
      draftContent: payload.prompt,
      startupPlan,
      draftLaunchedNatively,
      startupPlanFailed: false
    })
  }
  return { ok: true }
}

function executeSessionForkLaunch(
  requestId: string,
  worktreeId: string,
  hostId: ExecutionHostId,
  payload: OwnershipSessionForkLaunchPayload
): OwnerLaunchExecutionOutcome {
  const agentSessionLaunchPlan = planAgentSessionLaunch(useAppStore.getState(), {
    requestId,
    agent: payload.agent,
    workspace: { kind: 'git-worktree', worktreeId },
    prompt: payload.prompt,
    promptDelivery: 'draft'
  })
  const result = launchAgentInNewTabWithOutcome({
    agent: payload.agent,
    worktreeId,
    prompt: payload.prompt,
    promptDelivery: 'draft',
    launchSource: 'terminal_context_menu',
    agentSessionLaunchPlan,
    workspaceExecutionHostId: hostId,
    ...(payload.launchPlatform ? { launchPlatform: payload.launchPlatform } : {})
  })
  if (!result || 'refused' in result) {
    return {
      ok: false,
      message: translate(
        'ownership.launchAgent.forkStartFailed',
        'Could not start the session fork agent.'
      )
    }
  }
  mountCreatedWorktreeStartupTabsInBackground(worktreeId)
  // If async prompt delivery later fails, preserve fork context via clipboard and surface a notice.
  void settleAgentTabLaunch(result)
    .then(async (settled) => {
      const delivery =
        result.promptDeliveryResult ??
        (settled.kind === 'structured' ? settled.promptDeliveryResult : undefined)
      if (
        (settled.kind !== 'terminal' && settled.kind !== 'structured') ||
        (delivery && !(await newAgentPromptOutcome({ delivery })).delivered)
      ) {
        try {
          await window.api.ui.writeTerminalClipboardText(payload.prompt)
          toast.message(
            translate(
              'auto.components.terminal.pane.terminal.agent.session.fork.c00421d320',
              'Fork context copied. Launch an agent and paste it to start the fork.'
            )
          )
        } catch {
          toast.error(
            translate(
              'auto.components.terminal.pane.terminal.agent.session.fork.2317900211',
              'Failed to copy fork context.'
            )
          )
        }
      }
    })
    .catch(() => {})
  return { ok: true }
}

export function executeOwnerWindowAgentLaunch(
  request: OwnershipAgentLaunchRequest
): OwnerLaunchExecutionOutcome {
  const worktreeId = request.workspace.workspaceKey
  const hostId = request.workspace.hostId
  switch (request.payload.kind) {
    case 'work-item-direct':
      return executeWorkItemDirectLaunch(request.requestId, worktreeId, hostId, request.payload)
    case 'session-fork':
      return executeSessionForkLaunch(request.requestId, worktreeId, hostId, request.payload)
    case 'worktree-creation':
      return executeWorktreeCreationLaunch(worktreeId, hostId, request.payload)
  }
}
