import { threadPromptDigest } from '#shared/notifications/thread-snooze'
import { TERMINAL_HIDDEN } from '#shared/terminal/input/terminal-question'
import { SECOND_TAP_MS } from '../../components/motion/sheet-motion-values'
import { pressLandedAt } from '../../platform/repeat-tap'

type Terminal = {
  /** Any other program's menu takes its keys as they come. */
  hasAgent: boolean
  /** Since when its agent's status tells of a question, null once it asks nothing. */
  askedAt: number | null
  promptDigest: string | null
  /** Prompts its status named while the screen showed their question, which tells sooner that it is gone. */
  shownPrompts: Set<string>
  /** What its screen asks as `readTerminalQuestion` has it, and since when that can be read there. */
  screen?: { asks: string | null | undefined; digest: string | null; at: number }
  /** Since when it lies in front of the person; null behind its chat. */
  frontAt: number | null
  /** The last time something pressed too soon was held back. */
  refusedAt: number
}

const terminals = new Map<string, Terminal>()

function terminalOf(handle: string): Terminal {
  const known = terminals.get(handle)
  const terminal = known ?? {
    hasAgent: true,
    askedAt: null,
    promptDigest: null,
    shownPrompts: new Set(),
    frontAt: 0,
    refusedAt: 0
  }
  terminals.set(handle, terminal)
  return terminal
}

export function noteTerminalQuestion(handle: string, at: number | null, prompt?: string): void {
  const terminal = terminalOf(handle)
  const digest = prompt ? threadPromptDigest(prompt) : null
  if (at === null) {
    terminal.shownPrompts.clear()
  }
  terminal.askedAt = digest && terminal.shownPrompts.has(digest) ? null : at
  // Kept after its answer: the computer can have it on record until the agent's next report.
  terminal.promptDigest = digest ?? terminal.promptDigest
}

export function noteTerminalAgent(handle: string, hasAgent: boolean): void {
  terminalOf(handle).hasAgent = hasAgent
}

export function noteTerminalInFront(handle: string, at: number | null): void {
  terminalOf(handle).frontAt = at
}

/** As of this frame. Not `readable` with nothing drawn yet, or scrolled up from it. */
export function noteTerminalScreen(
  handle: string,
  asks: string | null | undefined,
  readable: boolean
): void {
  const terminal = terminalOf(handle)
  const { screen } = terminal
  const now = performance.now()
  // Scrolled away from, a question that has been read stays read.
  const turned = screen && (readable ? screen.at === Infinity : now - screen.at < SECOND_TAP_MS)
  if (screen?.asks && screen.asks !== asks) {
    terminal.askedAt = null
    terminal.shownPrompts.add(terminal.promptDigest ?? '')
  }
  if (!screen || screen.asks !== asks || turned) {
    const digest = asks ? threadPromptDigest(asks) : null
    terminal.screen = { asks, digest, at: readable ? now : Infinity }
  }
}

export const forgetTerminalScreen = (handle: string): void => void delete terminalOf(handle).screen

/** Since when its question can be read, null without one. The screen knows better than the status, which names
 *  one of several at most, and not when Claude's message box still takes the keys. */
function askedSince(handle: string): number | null {
  const { hasAgent, askedAt, screen: drawn, frontAt, refusedAt } = terminalOf(handle)
  const screen = hasAgent && frontAt !== null ? drawn : undefined
  const at = screen?.asks ? screen.at : askedAt
  return at === null || screen?.asks === null
    ? null
    : Math.max(at, screen?.at ?? 0, frontAt ?? 0, refusedAt)
}

export const terminalAsks = (handle: string): boolean => askedSince(handle) !== null

/**
 * Bytes answer whatever their terminal asks as they arrive, so all that is sent to one comes by here. Null when
 * it asks something that could not be read yet as the press began; else what lets the computer drop them if it
 * asks something new by then.
 */
export function terminalQuestionSeen(
  handle: string,
  { pressedAt = pressLandedAt(), scrolls = false } = {}
): { interactivePromptSeen: string | null; screenQuestionSeen?: string | null } | null {
  const terminal = terminalOf(handle)
  const since = askedSince(handle)
  if (since !== null && pressedAt - since < SECOND_TAP_MS) {
    if (!scrolls) {
      // Someone still typing a sentence hasn't looked up: the wait starts over with every key.
      terminal.refusedAt = performance.now()
    }
    return null
  }
  const screenQuestionSeen = terminal.frontAt === null ? TERMINAL_HIDDEN : terminal.screen?.digest
  return { interactivePromptSeen: terminal.promptDigest, screenQuestionSeen }
}
