// The model and effort a chat kept after its agent's sign-in changed, as a pause or a notice names them.

const MAX_SELECTION_TEXT = 256

export type AgentSessionSelectionPart = 'model' | 'effort'

export type AgentSessionSelection = {
  /** Which part the new sign-in refused; a notice names the model. */
  which: AgentSessionSelectionPart
  /** The model as the chat lists it. */
  model: string
  effort?: string
  /** Epoch ms, only when the agent's own refusal named a reset. */
  resetsAt?: number
}

function boundedText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() && value.length <= MAX_SELECTION_TEXT
    ? value
    : undefined
}

export function readAgentSessionSelection(value: unknown): AgentSessionSelection | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const record: Record<string, unknown> = { ...value }
  const model = boundedText(record.model)
  if ((record.which !== 'model' && record.which !== 'effort') || !model) {
    return undefined
  }
  const effort = boundedText(record.effort)
  const resetsAt =
    typeof record.resetsAt === 'number' && Number.isFinite(record.resetsAt) && record.resetsAt > 0
      ? record.resetsAt
      : undefined
  return {
    which: record.which,
    model,
    ...(effort ? { effort } : {}),
    ...(resetsAt ? { resetsAt } : {})
  }
}
