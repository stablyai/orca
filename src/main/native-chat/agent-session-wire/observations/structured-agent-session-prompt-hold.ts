// Hold newly raised prompt attention edges briefly so prompts withdrawn by a PermissionRequest hook stay silent.

import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAttentionEdge } from '#shared/agent-session/view/agent-session-attention'
import type {
  AgentSessionPromptKind,
  AgentSessionTurnCompletion
} from '#shared/agent-session/view/agent-session-turn-completion-wire'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'

// Claude cancels a tool request a user PermissionRequest hook allowed within ~2-350 ms.
export const PROMPT_ATTENTION_HOLD_MS = 1_000

export type PromptHoldRequestMark = { kind: string; id: string }

type HeldPrompt = {
  ids: Set<string>
  timer: ReturnType<typeof setTimeout>
}

type OwedCompletion = {
  mark: PromptHoldRequestMark
  completion: AgentSessionTurnCompletion
  heard?: Set<string>
}

export const onlyQuestions = (flag: boolean | undefined) =>
  flag ? { asksOnlyQuestions: true as const } : {}

export const sameMark = (a: PromptHoldRequestMark | null, b: PromptHoldRequestMark) =>
  a?.kind === b.kind && a.id === b.id

export type PromptHoldCallbacks = {
  isCurrent: () => boolean
  readSettled: () => PromptHoldRequestMark | null
  readPrompts: () => ReadonlySet<string>
  readPromptKind?: (promptId: string) => AgentSessionPromptKind | undefined
  readAsksOnlyQuestions: () => boolean
  readLatestState: () => StructuredAgentSessionStatusState
  readTurnHold: (state: StructuredAgentSessionStatusState) => 'switch' | 'goal' | 'workers' | null
  broadcastPromptAware: (event: AgentSessionAttentionEdge, heard?: Set<string>) => void
  broadcastRaisedTogether: (event: AgentSessionAttentionEdge) => void
}

/** Tracks pending prompt-attention hold timers and any settled turn completion awaiting them. */
export class SessionPromptHolds {
  private readonly holds = new Set<HeldPrompt>()
  private owed: OwedCompletion | null = null

  constructor(
    private readonly callbacks: PromptHoldCallbacks,
    private readonly isStopped: () => boolean = () => false
  ) {}

  clear(): void {
    for (const hold of this.holds) {
      clearTimeout(hold.timer)
    }
    this.holds.clear()
    this.owed = null
  }

  clearOwed(): void {
    this.owed = null
  }

  prune(prompts: ReadonlySet<string>): void {
    for (const hold of this.holds) {
      for (const id of hold.ids) {
        if (!prompts.has(id)) {
          hold.ids.delete(id)
        }
      }
      // Keep an empty hold alive only while a settled turn waits on it for owed delivery.
      if (hold.ids.size === 0 && !this.owed) {
        clearTimeout(hold.timer)
        this.holds.delete(hold)
      }
    }
  }

  observe(input: {
    sessionId: string
    scope: AgentSessionExecutionLocation
    cursor: AgentJournalCursor
    raisedAt: number
    pendingPromptIds: readonly string[]
    raised: readonly string[]
    prompts: ReadonlySet<string>
    owed?: {
      mark: PromptHoldRequestMark
      completion: AgentSessionTurnCompletion
      heard?: Set<string>
    }
  }): void {
    if (this.isStopped()) {
      return
    }
    this.prune(input.prompts)
    const allHeld =
      input.pendingPromptIds.length > 0 &&
      input.pendingPromptIds.every((id) => input.raised.includes(id) || this.isHeld(id))
    if (input.owed && allHeld) {
      this.owed = input.owed
    }
    if (input.raised.length === 0) {
      if (this.owed && this.holds.size === 0) {
        this.deliverOwed()
      }
      return
    }
    const prompt = {
      scope: input.scope,
      sessionId: input.sessionId,
      journalCursor: input.cursor,
      raisedAt: input.raisedAt
    }
    // Only a prompt still pending after the hold alerts; one withdrawn or answered by then stays quiet.
    const hold: HeldPrompt = {
      ids: new Set(input.raised),
      timer: setTimeout(() => {
        if (!this.callbacks.isCurrent() || !this.holds.has(hold)) {
          return
        }
        this.holds.delete(hold)
        const prompts = this.callbacks.readPrompts()
        const [announced, ...raisedTogether] = [...hold.ids].filter((id) => prompts.has(id))
        if (announced !== undefined) {
          this.owed = null
          const asks = onlyQuestions(this.callbacks.readAsksOnlyQuestions())
          const edge = (promptId: string): AgentSessionAttentionEdge => {
            const promptKind = this.callbacks.readPromptKind?.(promptId)
            return {
              type: 'prompt',
              prompt: {
                ...prompt,
                promptId,
                ...(promptKind ? { promptKind } : {}),
                ...asks
              }
            }
          }
          this.callbacks.broadcastPromptAware(edge(announced))
          for (const promptId of raisedTogether) {
            this.callbacks.broadcastRaisedTogether(edge(promptId))
          }
        } else if (this.holds.size === 0) {
          this.deliverOwed()
        }
      }, PROMPT_ATTENTION_HOLD_MS)
    }
    hold.timer.unref?.()
    this.holds.add(hold)
  }

  private isHeld(id: string): boolean {
    for (const hold of this.holds) {
      if (hold.ids.has(id)) {
        return true
      }
    }
    return false
  }

  /** The settled end prompt-aware subscribers missed because its prompts all left inside the hold. */
  private deliverOwed(): void {
    const owed = this.owed
    if (!owed || !sameMark(this.callbacks.readSettled(), owed.mark)) {
      this.owed = null
      return
    }
    const prompts = this.callbacks.readPrompts()
    if (prompts.size === 0) {
      const hold = this.callbacks.readTurnHold(this.callbacks.readLatestState())
      if (hold === 'goal' || hold === 'switch') {
        this.owed = null
        return
      }
      if (hold === 'workers') {
        return
      }
    }
    this.owed = null
    // Its prompts are gone: report what waits now, not what waited when the turn settled.
    const { awaitingUser: _, asksOnlyQuestions: __, ...base } = owed.completion
    const now =
      prompts.size > 0
        ? { awaitingUser: true as const, ...onlyQuestions(this.callbacks.readAsksOnlyQuestions()) }
        : {}
    this.callbacks.broadcastPromptAware(
      { type: 'completion', completion: { ...base, ...now } },
      owed.heard
    )
  }
}

/** Shutdown gate that cancels active prompt holds, blocks new ones and sends held approval alerts. */
export class PromptHoldGate {
  private stopped = false
  readonly isStopped = (): boolean => this.stopped
  private readonly members = new Set<SessionPromptHolds>()

  constructor(private readonly approvalHolds: { releaseAll: () => void }) {}

  create(callbacks: PromptHoldCallbacks): SessionPromptHolds {
    const holds = new SessionPromptHolds(
      {
        ...callbacks,
        isCurrent: () => !this.stopped && callbacks.isCurrent(),
        broadcastPromptAware: (event, heard) => {
          if (!this.stopped) {
            callbacks.broadcastPromptAware(event, heard)
          }
        },
        broadcastRaisedTogether: (event) => {
          if (!this.stopped) {
            callbacks.broadcastRaisedTogether(event)
          }
        }
      },
      () => this.stopped
    )
    if (!this.stopped) {
      this.members.add(holds)
    }
    return holds
  }

  delete(holds: SessionPromptHolds | undefined): void {
    if (!holds) {
      return
    }
    holds.clear()
    this.members.delete(holds)
  }

  stop(): void {
    this.stopped = true
    this.approvalHolds.releaseAll()
    for (const holds of this.members) {
      holds.clear()
    }
    this.members.clear()
  }
}
