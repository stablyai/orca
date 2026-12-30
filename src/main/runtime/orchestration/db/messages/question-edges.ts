// The writes an agent question's notice decision depends on, told after the write that made them
// commits (node:sqlite is synchronous, so a microtask runs after it, or after its rollback).

export type QuestionEdge =
  /** Questions were taken by this taker key; `inTurn` when the taker took them in its own turn. */
  | { kind: 'take'; taker: string; ids: readonly string[]; inTurn: boolean }
  /** Whoever was to answer changed after the question was taken: the Run's coordinator, or a settled
   *  worker whose helper asked it. */
  | { kind: 'coordinator'; taker: string; messageId: string }
  /** Mail's Enter is about to be typed for this terminal taker, whose turn can answer questions it
   *  already holds; `startsTurn` false once that Enter was refused, left in the prompt or lost. */
  | { kind: 'submit'; taker: string; startsTurn: boolean }
  /** These messages were read, delivered, or ended a handover. */
  | { kind: 'mail'; ids: readonly string[] }
  /** A delivery pass for this mailbox ended. */
  | { kind: 'mailbox'; mailbox: string }
  /** A pointer typed into this terminal settled. */
  | { kind: 'pane'; ptyId: string }
  /** A Dispatch, its worker's start or its question changed, or its resumed worker rests;
   *  `leftQuestion` is the one it was tied to before, whose taker nothing links to it any more. */
  | { kind: 'dispatch'; id: string; leftQuestion?: string }
  /** A worker's Dispatch moved to the terminal its agent resumed in. */
  | { kind: 'rebound'; from: string; to: string }
  /** An awaiting bot question ended, or its sender heard it waits on its owner: a question it was
   *  sent to answer may wait on it. */
  | { kind: 'settled'; id: string }
  /** A paired computer answered a pull again: a notice it couldn't take before is sent again. */
  | { kind: 'reachable'; environmentId: string }

const listeners = new Set<(edge: QuestionEdge) => void>()

export function listenForQuestionEdges(listener: (edge: QuestionEdge) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function noteQuestionEdge(edge: QuestionEdge): void {
  if (listeners.size === 0) {
    return
  }
  queueMicrotask(() => {
    for (const listener of listeners) {
      try {
        listener(edge)
      } catch (error) {
        console.warn('[agent-questions] a question edge listener failed', error)
      }
    }
  })
}
