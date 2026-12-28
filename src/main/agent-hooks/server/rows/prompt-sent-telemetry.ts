import { createHash, randomBytes } from 'node:crypto'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  AGENT_KIND_VALUES,
  type AgentKind
} from '#shared/telemetry/schemas/telemetry-property-schemas'
import { track } from '../../../telemetry/client'
import { getCohortAtEmit } from '../../../telemetry/cohort-classifier'
import type { EnrichedAgentHookEventPayload } from './status-row-types'

export const AGENT_PROMPT_SENT_AGENT_KINDS = new Set<AgentKind>(AGENT_KIND_VALUES)

export function agentTypeToPromptSentAgentKind(agentType: AgentType | undefined): AgentKind {
  const normalized = agentType?.trim().toLowerCase()
  if (!normalized || normalized === 'unknown') {
    return 'other'
  }
  if (normalized === 'claude') {
    return 'claude-code'
  }
  return AGENT_PROMPT_SENT_AGENT_KINDS.has(normalized as AgentKind)
    ? (normalized as AgentKind)
    : 'other'
}

type SentPrompt = {
  agentKind: AgentKind
  promptHash: string
  promptInteractionKey?: string
  /** The newest id heard, also of a prompt not counted because it repeats the last one's text. */
  heardKey?: string
}

/** Counts each prompt a hook proves was submitted, once, however many hooks repeat it. */
export class PromptSentTelemetry {
  private readonly lastSentByPaneKey = new Map<string, SentPrompt>()
  private readonly hashSalt = randomBytes(16).toString('hex')

  /** Returns whether the prompt's own id tells it from the last one heard here. */
  trackAccepted(
    payload: AgentHookEventPayload,
    previousStatus: EnrichedAgentHookEventPayload | undefined
  ): boolean {
    if (payload.isReplay === true || payload.hasExplicitPrompt !== true) {
      return false
    }
    const prompt = payload.payload.prompt?.trim() ?? ''
    if (prompt.length === 0) {
      return false
    }
    const agentKind = agentTypeToPromptSentAgentKind(payload.payload.agentType)
    const promptHash = this.hashPrompt(prompt)
    const promptInteractionKey =
      typeof payload.promptInteractionKey === 'string' &&
      payload.promptInteractionKey.trim().length > 0
        ? payload.promptInteractionKey.trim()
        : undefined
    const previousDedupe = this.lastSentByPaneKey.get(payload.paneKey)
    const isOtherPrompt =
      promptInteractionKey !== undefined &&
      previousDedupe?.heardKey !== undefined &&
      previousDedupe.heardKey !== promptInteractionKey
    if (previousDedupe && promptInteractionKey !== undefined) {
      previousDedupe.heardKey = promptInteractionKey
    }
    const isCompletedTurnBoundary =
      previousStatus?.payload.state === 'done' && payload.payload.state === 'working'
    if (
      previousDedupe?.agentKind === agentKind &&
      previousDedupe.promptInteractionKey !== undefined &&
      previousDedupe.promptInteractionKey === promptInteractionKey &&
      (agentKind === 'opencode' || previousDedupe.promptHash === promptHash)
    ) {
      return isOtherPrompt
    }
    if (
      previousDedupe?.agentKind === agentKind &&
      previousDedupe.promptHash === promptHash &&
      !(
        previousStatus?.payload.state === 'done' &&
        payload.payload.state === 'done' &&
        previousDedupe.promptInteractionKey !== undefined &&
        promptInteractionKey !== undefined &&
        previousDedupe.promptInteractionKey !== promptInteractionKey
      ) &&
      !isCompletedTurnBoundary
    ) {
      return isOtherPrompt
    }
    this.lastSentByPaneKey.set(payload.paneKey, {
      agentKind,
      promptHash,
      promptInteractionKey,
      heardKey: promptInteractionKey
    })
    try {
      // Hooks prove prompt submission but cannot identify the launching UI.
      track('agent_prompt_sent', {
        agent_kind: agentKind,
        launch_source: 'unknown',
        request_kind: 'followup',
        ...getCohortAtEmit()
      })
    } catch (err) {
      console.error('[agent-hooks] prompt-sent telemetry failed', err)
    }
    return isOtherPrompt
  }

  /** Whether hooks have reported a prompt from this pane's agent. */
  hearsPrompts(paneKey: string): boolean {
    return this.lastSentByPaneKey.has(paneKey)
  }

  trackedPaneKeys(): Iterable<string> {
    return this.lastSentByPaneKey.keys()
  }

  move(fromPaneKey: string, toPaneKey: string): void {
    const sent = this.lastSentByPaneKey.get(fromPaneKey)
    if (sent) {
      this.lastSentByPaneKey.delete(fromPaneKey)
      this.lastSentByPaneKey.set(toPaneKey, sent)
    }
  }

  forget(paneKey: string): void {
    this.lastSentByPaneKey.delete(paneKey)
  }

  clear(): void {
    this.lastSentByPaneKey.clear()
  }

  private hashPrompt(prompt: string): string {
    return createHash('sha256').update(this.hashSalt).update('\0').update(prompt).digest('hex')
  }
}
