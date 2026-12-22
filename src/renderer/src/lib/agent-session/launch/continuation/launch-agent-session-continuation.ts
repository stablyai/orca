import {
  notifyContextNotSent,
  notifyDraftPending,
  notifyDeliveryFailed,
  notifyDeliveryUnconfirmed,
  notifyStartUnconfirmed
} from './continuation-delivery-notifications'
import { toast } from 'sonner'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { ensureDetectedAgentsForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { settleAgentTabLaunch } from '../new-tab/launch-agent-in-new-tab-host-agents'

import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { useAppStore } from '@/store/index'
import {
  acquireAgentLaunchChoices,
  AgentLaunchChoiceCancelled
} from '../inventory/host-chat-program-acquisition'
import { agentChoicePending } from '../inventory/host-chat-program'
import { worktreeLaunchWorkspace } from '../routing/agent-launch-route-input'
import { isTuiAgentEnabled } from '../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { LaunchSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  adoptAgentSessionLaunchVerdict,
  planAgentSessionLaunch
} from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { AgentLaunchRoute } from '@/lib/agent-session/launch/routing/agent-launch-routing'
import type { NativeChatLaunchPromptDelivery } from '@/lib/agent-session/launch/prompt/native-chat-launch-prompt-delivery'
import { translate } from '@/i18n/i18n'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { workspaceNavigationToastAction } from '@/lib/workspace/activation/workspace-navigation-toast-action'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { botOfHomeWorkspace } from '../../../../../../shared/bots/bot-homes'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'

type LaunchAgentSessionContinuationArgs = {
  agent: TuiAgent
  prompt: string
  worktreeId: string
  groupId?: string | null
  initialCwd?: string | null
  validateDestination?: (hostId: ExecutionHostId | undefined) => boolean
  launchChoice?: AgentLaunchChoice
  launchSource: LaunchSource
  signal?: AbortSignal
  sessionOptions?: Readonly<Record<string, string>>
  chatSessionOptions?: Readonly<Record<string, string>>
  agentArgs?: string | null
  replacedSessionId?: string
}

/** Detected agents, then those that open as a chat on the workspace's host without their CLI. */
export function detectAgentSessionContinuationAgents(worktreeId: string, signal?: AbortSignal) {
  return acquireAgentLaunchChoices(
    worktreeLaunchWorkspace(worktreeId),
    () => ensureDetectedAgentsForWorktree(useAppStore.getState(), worktreeId),
    signal
  )
}

async function ensureAgentAvailable(
  agent: TuiAgent,
  worktreeId: string,
  route: AgentLaunchRoute,
  signal?: AbortSignal
): Promise<boolean> {
  const state = useAppStore.getState()
  const label = getAgentLabel(agent)
  if (!isTuiAgentEnabled(agent, state.settings?.disabledTuiAgents)) {
    toast.error(
      translate(
        'components.agentSessionContinuation.agentDisabled',
        '{{agent}} is disabled in Agent settings.',
        { agent: label }
      )
    )
    return false
  }

  let choices: { detected: readonly TuiAgent[] | null; offered: readonly TuiAgent[] }
  try {
    choices = await detectAgentSessionContinuationAgents(worktreeId, signal)
  } catch (error) {
    if (error instanceof AgentLaunchChoiceCancelled) {
      return false
    }
    console.error('Agent detection failed for session continuation', error)
    choices = { detected: [], offered: [] }
  }
  // A terminal runs the agent's CLI; only a chat can open through a host-run chat program.
  if (
    route === 'terminal-tui'
      ? choices.detected?.includes(agent)
      : choices.offered.includes(agent) ||
        agentChoicePending(useAppStore.getState(), agent, worktreeLaunchWorkspace(worktreeId), null)
  ) {
    return true
  }

  toast.error(
    translate(
      'components.agentSessionContinuation.agentUnavailable',
      '{{agent}} was not detected on this workspace host.',
      { agent: label }
    )
  )
  return false
}

function resolveContinuationPromptDelivery(
  agent: TuiAgent,
  route: AgentLaunchRoute
): NativeChatLaunchPromptDelivery {
  // An automatic Enter can accept Claude's TUI startup warning and exit it (#21912); native chat has no such screen.
  return agent === 'claude' && route === 'terminal-tui' ? 'draft' : 'submit-after-ready'
}

export async function launchAgentSessionContinuation({
  agent,
  prompt,
  worktreeId,
  groupId,
  initialCwd,
  validateDestination,
  launchChoice,
  launchSource,
  signal,
  sessionOptions,
  chatSessionOptions,
  agentArgs,
  replacedSessionId
}: LaunchAgentSessionContinuationArgs): Promise<
  boolean | 'unconfirmed' | 'context-not-sent' | 'draft-pending'
> {
  const label = getAgentLabel(agent)
  // Blind PTY writes do not prove prompt delivery; claiming success can hide a lost handoff (#22479).
  let deliveryUnconfirmed = false
  const delivery = {
    agent,
    worktreeId,
    ...(sessionOptions ? { sessionOptions: { ...sessionOptions } } : {}),
    ...(chatSessionOptions !== undefined ? { chatSessionOptions: { ...chatSessionOptions } } : {}),
    ...(agentArgs !== undefined ? { agentArgs } : {}),
    ...(groupId ? { groupId } : {}),
    prompt,
    // A chat the host declines reopens as a terminal with these arguments, so they keep its delivery.
    promptDelivery: resolveContinuationPromptDelivery(agent, 'terminal-tui'),
    launchSource,
    ...(initialCwd ? { initialCwd } : {}),
    onPromptDeliveryUnconfirmed: () => {
      deliveryUnconfirmed = true
    },
    onPromptDelivered: () => {
      if (deliveryUnconfirmed) {
        notifyDeliveryUnconfirmed(label, prompt)
        return
      }
      toast.success(
        translate(
          'components.agentSessionContinuation.sent',
          'Session context sent to {{agent}} in a new session.',
          { agent: label }
        ),
        {
          description: workspaceName,
          duration: Infinity,
          dismissible: true,
          action: workspaceNavigationToastAction({
            workspaceId: worktreeId,
            executionHostId
          })
        }
      )
    }
  }
  const request = {
    ...delivery,
    ...(delivery.sessionOptions ? { launchOptions: delivery.sessionOptions } : {}),
    ...(delivery.chatSessionOptions !== undefined
      ? { chatLaunchOptions: delivery.chatSessionOptions }
      : {}),
    requestId: createNonSecureContextUuid(),
    workspace: worktreeLaunchWorkspace(worktreeId),
    tuiCustomization: { cwd: initialCwd }
  }
  // Capture preference routes before detection awaits; only deliberate picks demand a surface.
  const planned = launchChoice
    ? adoptAgentSessionLaunchVerdict({ ...request, ...launchChoice, worktreeId })
    : planAgentSessionLaunch(useAppStore.getState(), request)
  const plan = adoptAgentSessionLaunchVerdict({
    ...planned,
    promptDelivery: resolveContinuationPromptDelivery(agent, planned.route)
  })
  // A dialog closed while detection ran must not start the session the user just left.
  if (!(await ensureAgentAvailable(agent, worktreeId, plan.route, signal)) || signal?.aborted) {
    return false
  }
  const state = useAppStore.getState()
  const executionHostId =
    plan.executionHostId ?? getResolvedExecutionHostIdForWorktree(state, worktreeId) ?? undefined
  const workspace = state.getKnownWorktreeById(worktreeId, executionHostId)
  const workspaceName =
    (workspace && resolveWorktreeDisplayName(workspace)) || initialCwd || worktreeId
  // Once a destination is lost, neither a retry nor a later prompt may revive this launch.
  let cancelled = false
  const handoffReceipt = validateDestination
    ? { createUnconfirmed: false, contextNotSent: false, draftPending: false }
    : undefined
  const localPaste = { pasted: false, submitted: false }
  // After local tab creation the dialog closes, but the destination must still be eligible.
  const beforePaste = (): boolean => {
    cancelled ||= validateDestination?.(executionHostId) === false
    return !cancelled
  }
  const canOpen = validateDestination ? () => !signal?.aborted && beforePaste() : undefined
  const result = launchAgentInNewTabWithOutcome({
    ...delivery,
    agentSessionLaunchPlan: plan,
    beforeSurfaceOpen: canOpen
      ? () =>
          canOpen() &&
          activateAndRevealWorkspace(worktreeId, {
            executionHostId,
            providesInitialSurface: true
          }) !== false
      : undefined,
    canOpenAfterAdmission: canOpen,
    localHandoff: validateDestination ? { pasteReceipt: localPaste, beforePaste } : undefined,
    handoffReceipt
  })
  if (!result || 'refused' in result) {
    return false
  }
  const adoptContinuedHome = (nextSessionId: string): void => {
    if (!replacedSessionId) {
      return
    }
    const hostId = executionHostId ?? LOCAL_EXECUTION_HOST_ID
    const bot = botOfHomeWorkspace(readHostBots(hostId), worktreeId)
    if (bot) {
      void callBotRpc({ hostId }, 'bots.chats.adoptContinuedHome', {
        botId: bot.id,
        replacedSessionId,
        nextSessionId
      }).catch((error) => {
        console.warn('[bots] Failed to adopt continued Home Chat:', error)
      })
    }
  }
  // An explicit destination must survive admission even when a provisional chat already exists.
  if (
    validateDestination ||
    (result.surface.kind === 'host-published' && result.structuredSettlement)
  ) {
    const settled = await settleAgentTabLaunch(result)
    if (settled.kind === 'cancelled' || settled.kind === 'failed') {
      if (handoffReceipt?.createUnconfirmed) {
        const eligible = () => validateDestination?.(executionHostId) === true
        notifyStartUnconfirmed(label, workspaceName, prompt, handoffReceipt, eligible)
        return 'unconfirmed'
      }
      return false
    }
    if (handoffReceipt?.draftPending) {
      notifyDraftPending(label, workspaceName)
      return 'draft-pending'
    }
    if (handoffReceipt?.contextNotSent) {
      notifyContextNotSent(label, workspaceName, prompt)
      return 'context-not-sent'
    }
    if (settled.kind === 'structured') {
      adoptContinuedHome(settled.sessionId)
    }
  } else if (replacedSessionId && result.structuredSettlement) {
    // Local chat tabs open synchronously; adopt the bot's Home Chat once the session id settles.
    void result.structuredSettlement
      .then((settled) => {
        if (settled.kind === 'structured') {
          adoptContinuedHome(settled.sessionId)
        }
      })
      .catch((error) => {
        console.warn('[bots] Failed to settle continued Home Chat:', error)
      })
  }

  if (result.promptDeliveryResult) {
    void result.promptDeliveryResult
      .then((delivery) => {
        if (!delivery.delivered && !delivery.failureNotified && !delivery.unconfirmed) {
          if (localPaste.pasted) {
            notifyDraftPending(label, workspaceName)
          } else if (handoffReceipt && cancelled) {
            notifyContextNotSent(label, workspaceName, prompt)
          } else {
            notifyDeliveryFailed(label, prompt)
          }
        }
      })
      .catch((error) => {
        console.error('Agent session continuation prompt delivery failed', error)
        notifyDeliveryFailed(label, prompt)
      })
  }
  return true
}
