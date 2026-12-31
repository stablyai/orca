import {
  isTerminalInputTooLargeWithYield,
  TERMINAL_INPUT_TOO_LARGE_ERROR
} from '#shared/terminal/input/terminal-input'

export const TERMINAL_INTERRUPT = '\x03'

/** An interrupt comes first: after the text it would cancel that text instead of what is running. */
export function buildTerminalSendPayload(action: {
  text?: string
  enter?: boolean
  interrupt?: boolean
}): string | null {
  let payload = action.interrupt ? TERMINAL_INTERRUPT : ''
  if (typeof action.text === 'string' && action.text.length > 0) {
    payload += action.text
  }
  if (action.enter) {
    payload += '\r'
  }
  return payload.length > 0 ? payload : null
}

export async function assertTerminalInputWithinLimitWithYield(
  text: string | undefined
): Promise<void> {
  if (text && (await isTerminalInputTooLargeWithYield(text))) {
    throw new Error(TERMINAL_INPUT_TOO_LARGE_ERROR)
  }
}
