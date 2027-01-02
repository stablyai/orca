import type { AgentPromptTurnStartEvidence } from './agent-prompt-submission-verification'

export type TurnStartKind = AgentPromptTurnStartEvidence['kind']

export type TurnFacts = Pick<
  AgentPromptTurnStartEvidence,
  'workingSequence' | 'workingStartedAt' | 'restedAt'
>

/** The first edge past `after`, which no later request may claim while the settled turn runs. */
export type DueEdge = {
  generation: number
  kind: TurnStartKind
  after: number
  requestId: string
  settledAt: TurnFacts
}

/** A turn shows as both a hook start and a title edge: once one settled a request, the other is still due. */
export class AgentPromptDueEdges {
  private readonly byPty = new Map<string, DueEdge>()

  get(ptyId: string): DueEdge | undefined {
    return this.byPty.get(ptyId)
  }

  forget(ptyId: string): void {
    this.byPty.delete(ptyId)
  }

  expect(
    ptyId: string,
    request: { generation: number; requestId: string; lastHookStart: number },
    evidence: AgentPromptTurnStartEvidence
  ): void {
    const { generation, requestId, lastHookStart } = request
    // The title edge is read first, so only a title-settled turn can already show its other edge.
    const due =
      evidence.kind === 'hook'
        ? { kind: 'lifecycle' as const, after: evidence.workingSequence }
        : { kind: 'hook' as const, after: lastHookStart }
    this.byPty.set(ptyId, { generation, requestId, ...due, settledAt: evidence })
  }

  /** The due edge once `current` shows it; dropped unseen when its turn is over. */
  take(
    ptyId: string,
    generation: number,
    current: TurnFacts
  ): (DueEdge & { value: number }) | null {
    const due = this.byPty.get(ptyId)
    if (!due || due.generation !== generation) {
      return null
    }
    if (turnOverSince(due, current)) {
      this.byPty.delete(ptyId)
      return null
    }
    const value = edgeValue(current, due.kind)
    if (value <= due.after) {
      return null
    }
    this.byPty.delete(ptyId)
    return { ...due, value: due.kind === 'lifecycle' ? due.after + 1 : value }
  }
}

function edgeValue(turn: TurnFacts, kind: TurnStartKind): number {
  return kind === 'lifecycle' ? turn.workingSequence : (turn.workingStartedAt ?? 0)
}

/** The main agent came to rest since the turn settled, or a newer turn shows by the edge that settled it. */
function turnOverSince({ kind, settledAt }: DueEdge, current: TurnFacts): boolean {
  const settledBy = kind === 'hook' ? 'lifecycle' : 'hook'
  return (
    (current.restedAt ?? 0) > (settledAt.restedAt ?? 0) ||
    edgeValue(current, settledBy) > edgeValue(settledAt, settledBy)
  )
}
