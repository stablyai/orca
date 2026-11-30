/** Reading terminal Codex's screen for a reply that may still be streaming. Codex writes a reply to
 *  its rollout only once it ends, but draws it as it arrives; its status row's timer
 *  ("• Working (1m 05s • esc to interrupt)") moves whether or not a reply does. */
const STATUS_ROW_RE = /esc to interrupt/i

/** The screen without what moves when no reply does. */
export function codexReplyScreen(lines: readonly string[]): string {
  return lines
    .filter((line) => !STATUS_ROW_RE.test(line))
    .map((line) => line.trimEnd())
    .join('\n')
}
