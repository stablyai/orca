import { threadPromptDigest } from '#shared/notifications/thread-snooze'
import { SECOND_TAP_MS } from '../../components/motion/sheet-motion-values'
import { pressLandedAt } from '../../platform/repeat-tap'

/** `at`: since when the agent's question can be read here, null once it asks nothing. */
type ShownQuestion = { at: number | null; digest: string | null }

const shown = new Map<string, ShownQuestion>()

export function noteTerminalQuestion(terminal: string, at: number | null, prompt?: string): void {
  // Kept after its answer: the computer can have it on record until the agent's next report.
  const digest = prompt ? threadPromptDigest(prompt) : (shown.get(terminal)?.digest ?? null)
  shown.set(terminal, { at, digest })
}

export const terminalAsks = (terminal: string): boolean =>
  typeof shown.get(terminal)?.at === 'number'

/**
 * Bytes answer whatever their terminal asks as they arrive, so all that is sent to one comes by here. Null when
 * it asks something that could not be read yet as the press began; else what lets the computer drop them if it
 * asks something new by then.
 */
export function terminalQuestionSeen(
  terminal: string,
  { pressedAt = pressLandedAt(), scrolls = false } = {}
): { interactivePromptSeen: string | null } | null {
  const question = shown.get(terminal)
  if (question && question.at !== null && pressedAt - question.at < SECOND_TAP_MS) {
    if (!scrolls) {
      // Someone still typing a sentence hasn't looked up: the wait starts over with every key.
      question.at = Math.max(question.at, performance.now())
    }
    return null
  }
  return { interactivePromptSeen: question?.digest ?? null }
}
