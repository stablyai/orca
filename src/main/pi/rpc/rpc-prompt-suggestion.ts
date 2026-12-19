import { randomUUID } from 'node:crypto'
import { readPromptSuggestionText } from '../../native-chat/agent-session-wire/publication/subscribers/agent-session-prompt-suggestion-text'
import { stripAnsiEscapeSequences } from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { AgentSessionPromptSuggestion } from '../../../shared/agent-session/agent-session-wire'

/** A Pi extension's guess at the next prompt: `ctx.ui.setWidget(key, [text])`; no lines clears it. */
export const PI_PROMPT_SUGGESTION_WIDGET = 'orca.promptSuggestion'
/** Set in Pi chats while Suggested prompts is on, so extensions know which widget key Orca shows. */
export const PI_PROMPT_SUGGESTION_ENV = 'ORCA_PI_PROMPT_SUGGESTION_WIDGET'

// oxlint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g

/** The first non-empty line of a reserved-widget frame; null clears. Undefined for any other frame. */
export function readPiPromptSuggestionFrame(frame: JsonlRpcRecord): string | null | undefined {
  if (frame.method !== 'setWidget' || frame.widgetKey !== PI_PROMPT_SUGGESTION_WIDGET) {
    return undefined
  }
  const lines = Array.isArray(frame.widgetLines) ? frame.widgetLines : []
  const first = lines
    .filter((line): line is string => typeof line === 'string')
    .flatMap((line) => line.split(/\r\n|\r|\n/))
    .map((line) =>
      stripAnsiEscapeSequences(line)
        .replace(/[\t\v\f]/g, ' ')
        .replace(CONTROL_CHARACTERS, '')
    )
    .find((line) => line.trim() !== '')
  return readPromptSuggestionText(first ?? '')
}

export class PiPromptSuggestions {
  constructor(
    private readonly events:
      | { setPromptSuggestion?: (suggestion: AgentSessionPromptSuggestion | null) => void }
      | undefined,
    private readonly enabled: (() => boolean) | undefined
  ) {}

  /** Clients hide a guess while a turn runs; an extension drops its own stale ones. */
  receive(text: string | null): void {
    if (text === null) {
      this.events?.setPromptSuggestion?.(null)
    } else if (this.enabled?.() ?? false) {
      this.events?.setPromptSuggestion?.({ id: randomUUID(), text })
    }
  }

  turnOpened(): void {
    this.events?.setPromptSuggestion?.(null)
  }
}
