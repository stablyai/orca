// Why: a held 10,312-char prompt with 142 LFs read as 10,597 on Windows Codex 0.162.1, i.e. 2 more
// per LF plus 1 per Enter the burst absorbed; the slack absorbs small counting drift.
export const HELD_PROMPT_EXTRA_CHARS_PER_LINE_FEED = 2
export const HELD_PROMPT_COUNT_SLACK_CHARS = 8

/** Whether a paste chip counting `shownChars` can cover `gap`: the paste over-counts LF and absorbed Enters (#56913). */
export function coversPastedChars(
  gap: string,
  shownChars: number,
  absorbedEnters: number
): boolean {
  const lineFeeds = gap.split('\n').length - 1
  return (
    shownChars >= [...gap.trim()].length &&
    shownChars <=
      [...gap].length +
        lineFeeds * HELD_PROMPT_EXTRA_CHARS_PER_LINE_FEED +
        absorbedEnters +
        HELD_PROMPT_COUNT_SLACK_CHARS
  )
}
