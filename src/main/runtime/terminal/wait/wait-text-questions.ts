/** Runs `question` on the lowercased wait text. Answers may be kept, so a question must be a stable
 *  function that reads nothing but its text and the active agent state rules. */
export type AskWaitText = <T>(question: (normalized: string) => T) => T

export function askingText(readText: () => string): AskWaitText {
  let normalized: string | null = null
  return (question) => question((normalized ??= readText().toLowerCase()))
}

/** `Recent` readers suit questions that look no further than the last screenful of lines. */
export type WaitTailText = {
  ask: AskWaitText
  askRecent: AskWaitText
  readRecent: () => string
}

export function wholeWaitText(readText: () => string): WaitTailText {
  let text: string | null = null
  const read = () => (text ??= readText())
  const ask = askingText(read)
  return { ask, askRecent: ask, readRecent: read }
}
