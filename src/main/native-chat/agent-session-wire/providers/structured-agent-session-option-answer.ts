import { utf8Head } from '../../agent-session-journal/item-lifecycle/journal-payload-bounds'

const OPTION_ANSWER_MAX_BYTES = 1024

/** A picked option reaches the agent as `label — description`, so it knows what the pick meant. */
export function optionAnswerWithDescription(label: string, description: unknown): string {
  const detail = typeof description === 'string' ? description.trim() : ''
  if (!detail) {
    return label
  }
  const prefix = `${label} — `
  const full = prefix + detail
  if (Buffer.byteLength(full, 'utf8') <= OPTION_ANSWER_MAX_BYTES) {
    return full
  }
  // A label that alone fills the budget is still sent whole, as before descriptions were added.
  const room = OPTION_ANSWER_MAX_BYTES - Buffer.byteLength(`${prefix}…`, 'utf8')
  return room > 0 ? `${prefix}${utf8Head(detail, room)}…` : label
}
