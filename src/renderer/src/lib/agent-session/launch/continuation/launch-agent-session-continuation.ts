import { toast } from 'sonner'
import { copyAgentLaunchPrompt } from '../prompt/copy-agent-launch-prompt'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { ensureDetectedAgentsForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'

import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useAppStore } from '@/store/index'
import {
  acquireAgentLaunchChoices,
  AgentLaunchChoiceCancelled
} from '../inventory/host-chat-program-acquisition'
import { agentChoiceOpensAsChat, agentChoicePending } from '../inventory/host-chat-program'
import { worktreeLaunchWorkspace } from '../routing/agent-launch-route-input'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { LaunchSource } from '#shared/telemetry/schemas/telemetry-property-schemas'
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
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { readAgentLaunchPreferencesForWorktree } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { isInheritedAgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import type { AgentSessionContinuationRequest } from '#shared/agent-session/conversation-context/agent-session-continuation'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'

type AgentSessionContinuationDeliveredNotice = {
  agent: string
  agentLabel: string
  workspaceId: string
  workspaceName: string
  executionHostId?: ExecutionHostId
}

type LaunchAgentSessionContinuationArgs = {
  agent: string
  agentLabel?: string
  prompt: string
  worktreeId: string
  groupId?: string | null
  initialCwd?: string | null
  launchChoice?: AgentLaunchChoice
  launchSource: LaunchSource
  signal?: AbortSignal
  sessionOptions?: Readonly<Record<string, string>>
  chatSessionOptions?: Readonly<Record<string, string>>
  agentArgs?: string | null
  /** Leaves the prompt in the new session's composer for you to edit and send. */
  keepPromptUnsent?: boolean
  replacedSessionId?: string
  cancelUsageLimitContinue?: AgentSessionContinuationRequest['cancelUsageLimitContinue']
  onPromptDeliveredNotice?: (notice: AgentSessionContinuationDeliveredNotice) => void
}

/** Detected agents, then those that open as a chat on the workspace's host without their CLI. */
export function detectAgentSessionContinuationAgents(worktreeId: string, signal?: AbortSignal) {
  return acquireAgentLaunchChoices(
    worktreeLaunchWorkspace(worktreeId),
    () =>
      ensureDetectedAgentsForWorktree(useAppStore.getState(), worktreeId, { wakeWslDistro: true }),
    signal
  )
}

async function ensureAgentAvailable(
  agent: string,
  label: string,
  worktreeId: string,
  route: AgentLaunchRoute,
  signal?: AbortSignal
): Promise<boolean> {
  // Custom ACP/CLI agents are configured by the host, not detected in the built-in catalog.
  if (!isTuiAgent(agent)) {
    return true
  }
  const state = useAppStore.getState()
  // The dialog's rule: a paired server's own disabled list, this computer's until it states one.
  const host = readAgentLaunchPreferencesForWorktree(state, worktreeId)
  const prefs = isInheritedAgentLaunchPreferences(host) ? state.settings : host
  if (!isTuiAgentEnabled(agent, prefs?.disabledTuiAgents)) {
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
        explicitChatOpens(agent, worktreeId, choices.detected) ||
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

/** Whether `agent` opens as a chat there when chat is asked for, whatever its default surface. */
export function explicitChatOpens(
  agent: TuiAgent,
  worktreeId: string,
  detected: readonly TuiAgent[] | null
): boolean {
  const state = useAppStore.getState()
  return agentChoiceOpensAsChat(state, agent, worktreeLaunchWorkspace(worktreeId), detected, 'chat')
}

function resolveContinuationPromptDelivery(
  agent: string,
  route: AgentLaunchRoute,
  keepPromptUnsent: boolean | undefined
): NativeChatLaunchPromptDelivery {
  // An automatic Enter can accept Claude's TUI startup warning and exit it (#21912); native chat has no such screen.
  return keepPromptUnsent || (agent === 'claude' && route === 'terminal-tui')
    ? 'draft'
    : 'submit-after-ready'
}

export async function launchAgentSessionContinuation({
  agent,
  agentLabel,
  prompt,
  worktreeId,
  groupId,
  initialCwd,
  launchChoice,
  launchSource,
  signal,
  sessionOptions,
  chatSessionOptions,
  agentArgs,
  keepPromptUnsent,
  replacedSessionId,
  cancelUsageLimitContinue,
  onPromptDeliveredNotice
}: LaunchAgentSessionContinuationArgs): Promise<boolean> {
  const label = agentLabel?.trim() || getAgentLabel(agent)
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
    promptDelivery: resolveContinuationPromptDelivery(agent, 'terminal-tui', keepPromptUnsent),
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
      // An unsent prompt waits in the composer the launch just revealed; nothing was delivered.
      if (keepPromptUnsent) {
        toast.success(
          translate(
            'components.agentSessionContinuation.staged',
            'Session context added to a new {{agent}} session as a draft. Review it, then send it.',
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
        return
      }
      onPromptDeliveredNotice?.({
        agent,
        agentLabel: label,
        workspaceId: worktreeId,
        workspaceName,
        executionHostId
      })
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
    promptDelivery: resolveContinuationPromptDelivery(agent, planned.route, keepPromptUnsent)
  })
  // A dialog closed while detection ran must not start the session the user just left.
  if (
    !(await ensureAgentAvailable(agent, label, worktreeId, plan.route, signal)) ||
    signal?.aborted
  ) {
    return false
  }
  const state = useAppStore.getState()
  const executionHostId =
    plan.executionHostId ?? getResolvedExecutionHostIdForWorktree(state, worktreeId) ?? undefined
  const workspace = state.getKnownWorktreeById(worktreeId, executionHostId)
  const workspaceName =
    (workspace && resolveWorktreeDisplayName(workspace)) || initialCwd || worktreeId
  const result = launchAgentInNewTabWithOutcome({ ...delivery, agentSessionLaunchPlan: plan })
  if (!result || 'refused' in result) {
    return false
  }
  let cancelledSourceUsageLimit = false
  const cancelSourceUsageLimitContinue = (): void => {
    if (!cancelUsageLimitContinue || cancelledSourceUsageLimit) {
      return
    }
    cancelledSourceUsageLimit = true
    const { target, sessionId, turnItemId, resetsAt: fallbackResetsAt } = cancelUsageLimitContinue
    const published = getStructuredAgentSessionStatusFeed(target)
      .getSnapshot()
      .get(sessionId)?.usageLimitContinue
    const publishedForTurn = published?.turnItemId === turnItemId ? published : undefined
    // Never overwrite a terminal failed state (which would re-expose re-arm) or re-send an already cancelled one.
    if (publishedForTurn?.state === 'failed' || publishedForTurn?.state === 'cancelled') {
      return
    }
    const resetsAt = publishedForTurn?.resetsAt ?? fallbackResetsAt ?? 0
    void callStructuredAgentSession(target, 'agentSession.cancelUsageLimitContinue', {
      sessionId,
      turnItemId,
      resetsAt
    }).catch((error) => {
      console.warn('[native-chat] Failed to cancel usage-limit auto-continue after handoff:', error)
    })
  }
  const cancelSourceAfterDelivery = (): void => {
    if (result.promptDeliveryResult) {
      void result.promptDeliveryResult
        .then((delivered) => {
          if (delivered.delivered || delivered.unconfirmed) {
            cancelSourceUsageLimitContinue()
          }
        })
        .catch(() => undefined)
    } else {
      cancelSourceUsageLimitContinue()
    }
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
  // A launch still waiting on its host has opened nothing yet: the handoff counts once a chat or
  // terminal exists, so a declined or cancelled one leaves the dialog open to retry.
  if (result.surface.kind === 'host-published' && result.structuredSettlement) {
    const settled = await result.structuredSettlement
    if (settled.kind === 'cancelled' || settled.kind === 'failed') {
      return false
    }
    if (settled.kind === 'structured') {
      cancelSourceAfterDelivery()
      adoptContinuedHome(settled.sessionId)
    } else if (settled.kind === 'terminal') {
      cancelSourceAfterDelivery()
    }
  } else if (result.structuredSettlement) {
    // Local chat tabs open synchronously; settle bot Home adoption and source cancel once the host confirms.
    void result.structuredSettlement
      .then((settled) => {
        if (settled.kind === 'structured') {
          cancelSourceAfterDelivery()
          adoptContinuedHome(settled.sessionId)
        } else if (settled.kind === 'terminal') {
          cancelSourceAfterDelivery()
        }
      })
      .catch((error) => {
        console.warn('[native-chat] Failed to settle continued session:', error)
      })
  } else if (result.terminalCompletion) {
    void result.terminalCompletion
      .then((completed) => {
        if (completed.outcome.status === 'created') {
          cancelSourceAfterDelivery()
        }
      })
      .catch((error) => {
        console.warn('[native-chat] Failed to settle continued terminal session:', error)
      })
  } else if (result.surface.kind === 'local-terminal') {
    cancelSourceAfterDelivery()
  }

  if (result.promptDeliveryResult) {
    void result.promptDeliveryResult
      .then((delivery) => {
        if (!delivery.delivered && !delivery.failureNotified && !delivery.unconfirmed) {
          notifyDeliveryFailed(label, prompt)
        }
      })
      .catch((error) => {
        console.error('Agent session continuation prompt delivery failed', error)
        notifyDeliveryFailed(label, prompt)
      })
  }
  return true
}

function notifyDeliveryFailed(agentLabel: string, prompt: string): void {
  toast.error(
    translate(
      'components.agentSessionContinuation.deliveryFailed',
      'The new {{agent}} session started, but its context could not be sent.',
      { agent: agentLabel }
    ),
    copyPromptToastAction(prompt)
  )
}

/** The prompt was written to the PTY but the agent never showed an input-ready composer. */
function notifyDeliveryUnconfirmed(agentLabel: string, prompt: string): void {
  toast.warning(
    translate(
      'components.agentSessionContinuation.deliveryUnconfirmed',
      'Orca could not confirm {{agent}} received the session context. Check the new session, and paste it yourself if its input is empty.',
      { agent: agentLabel }
    ),
    copyPromptToastAction(prompt)
  )
}

function copyPromptToastAction(prompt: string): {
  action: { label: string; onClick: () => void }
} {
  return {
    action: {
      label: translate('components.agentSessionContinuation.copyPrompt', 'Copy prompt'),
      onClick: () => {
        void copyAgentLaunchPrompt(prompt)
      }
    }
  }
}
