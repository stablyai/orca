import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import { randomUUID } from 'node:crypto'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionSendBody } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionFirstMessage } from '#shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type {
  AgentLaunchIntent,
  AgentLaunchPromptDisposal,
  AgentLaunchResult,
  AgentLaunchModeReceipt
} from '#shared/agent-launch/contracts/agent-launch-intent'
import { agentPromptRidesLaunchCommand } from '#shared/agent-launch/startup/tui-agent-startup'

import type { AgentLaunchSurfaceExecution } from './agent-launch-execution'
import type { AgentLaunchStructuredSurface } from './agent-launch-surface-factories'
import { combineLaunchWarnings } from './agent-launch-warnings'

function structuredLaunchSubmitText(intent: Pick<AgentLaunchIntent, 'prompt'>): string | undefined {
  return intent.prompt?.delivery === 'submit' && intent.prompt.text.trim().length > 0
    ? intent.prompt.text
    : undefined
}

export function launchDraftText(intent: Pick<AgentLaunchIntent, 'prompt'>): string | undefined {
  return intent.prompt?.delivery === 'draft' && intent.prompt.text.trim().length > 0
    ? intent.prompt.text
    : undefined
}

export function launchPromptCreateInputs(
  intent: Pick<AgentLaunchIntent, 'prompt'>,
  signal?: AbortSignal
): {
  firstMessage?: StructuredAgentSessionFirstMessage
  withoutPrompt?: true
  signal?: AbortSignal
} {
  const text = structuredLaunchSubmitText(intent)
  return text !== undefined
    ? {
        firstMessage: {
          clientMessageId: createStructuredAgentSessionOperationId(randomUUID),
          body: structuredAgentSessionSendBody(text, [])
        },
        ...(signal ? { signal } : {})
      }
    : { withoutPrompt: true as const }
}

export const HANDED_TO_TERMINAL: AgentLaunchPromptDisposal = { outcome: 'handed-to-terminal' }
const NOT_DELIVERED: AgentLaunchPromptDisposal = { outcome: 'not-delivered' }
const UNCONFIRMED: AgentLaunchPromptDisposal = { outcome: 'unconfirmed' }

/** Persist owed submits as unconfirmed: a crash during delivery must not invite duplicate turns. */
export function settledAtCreation(
  intent: Pick<AgentLaunchIntent, 'prompt'>,
  created: { promptRodeLaunchCommand?: boolean; structured?: AgentLaunchStructuredSurface }
): AgentLaunchPromptDisposal {
  if (created.structured?.firstMessage) {
    return { outcome: 'journaled', messageId: created.structured.firstMessage.clientMessageId }
  }
  if (created.structured) {
    return structuredLaunchSubmitText(intent) === undefined ? NOT_DELIVERED : UNCONFIRMED
  }
  if (created.promptRodeLaunchCommand) {
    return HANDED_TO_TERMINAL
  }
  return intent.prompt?.delivery === 'submit' ? UNCONFIRMED : NOT_DELIVERED
}

/** What the caller learns once its new terminal settled: its prompt's outcome, and why no agent started there. */
export async function settleTerminalLaunch(
  execution: AgentLaunchSurfaceExecution,
  surface: AgentLaunchResult,
  created: { promptRodeLaunchCommand?: boolean; terminalCreation?: RuntimeTerminalCreate }
): Promise<Pick<AgentLaunchResult, 'prompt' | 'warning'>> {
  const { intent, surfaces, signal } = execution
  const { handle } = surface.outcome
  const { terminalCreation } = created
  const [disposal, failedStart] = await Promise.all([
    created.promptRodeLaunchCommand
      ? HANDED_TO_TERMINAL
      : deliverTerminalLaunchPrompt(execution, handle, { freshLaunch: true, terminalCreation }),
    surfaces.readFailedStart?.({
      handle,
      agent: intent.agent,
      terminalCreation,
      ...(signal ? { signal } : {})
    })
  ])
  return failedStart
    ? {
        ...promptReceipt(intent, NOT_DELIVERED),
        warning: combineLaunchWarnings(surface.warning, failedStart)
      }
    : promptReceipt(intent, disposal)
}

/** PTY writes prove handoff, not consumption; drafts remain undelivered because acceptance is unobservable. */
export async function deliverTerminalLaunchPrompt(
  execution: AgentLaunchSurfaceExecution,
  handle: string,
  {
    freshLaunch,
    terminalCreation
  }: { freshLaunch: boolean; terminalCreation?: RuntimeTerminalCreate }
): Promise<AgentLaunchPromptDisposal> {
  const { intent, surfaces, signal } = execution
  if (!intent.prompt || intent.prompt.delivery !== 'submit' || signal?.aborted) {
    return NOT_DELIVERED
  }
  const delivered = await surfaces.deliverTerminalPrompt?.({
    handle,
    agent: intent.agent,
    freshLaunch,
    terminalCreation,
    prompt: intent.prompt,
    ...(signal ? { signal } : {})
  })
  return delivered ? HANDED_TO_TERMINAL : NOT_DELIVERED
}

function launchSubmitText(intent: AgentLaunchIntent): string | undefined {
  return intent.prompt?.delivery === 'submit' && intent.prompt.text ? intent.prompt.text : undefined
}

/** Offer argv prompts; only the surface building the typed line can confirm that they fit. */
function argvLaunchPrompt(intent: AgentLaunchIntent): string | undefined {
  const text = launchSubmitText(intent)
  return text && agentPromptRidesLaunchCommand(intent.agent) ? text : undefined
}

export function terminalPromptCreateInputs(intent: AgentLaunchIntent): {
  startupPrompt?: string
  startupDraft?: string
} {
  const startupPrompt = argvLaunchPrompt(intent)
  const startupDraft = launchDraftText(intent)
  return {
    ...(startupPrompt ? { startupPrompt } : {}),
    ...(startupDraft ? { startupDraft } : {})
  }
}

export function launchCommandPrompt(
  intent: AgentLaunchIntent,
  mode: AgentLaunchModeReceipt['mode']
): string | undefined {
  return mode === 'terminal' ? argvLaunchPrompt(intent) : undefined
}

export function promptReceipt(
  intent: AgentLaunchIntent,
  disposal: AgentLaunchPromptDisposal
): Pick<AgentLaunchResult, 'prompt'> {
  if (!intent.prompt) {
    return {}
  }
  return { prompt: { delivery: intent.prompt.delivery, ...disposal } }
}
