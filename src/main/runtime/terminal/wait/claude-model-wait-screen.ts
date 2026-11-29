/** Reading terminal Claude's screen for a reply that may still be streaming. Claude fires no hook
 *  and writes no transcript line until a block ends (probe 2026-11-21, 2.1.330), but draws the reply
 *  as it arrives; its spinner, footer and a running tool's timer move whether or not a reply does. */

// Claude's spinner and status line: a glyph, then its words ("✻ Waiting for API response · …").
const SPINNER_LINE_RE = /^\s*[\u00B7\u2722\u2733\u2736\u273B\u273D*\u2726]\s+\S/u
const FOOTER_RE = /esc to interrupt|shift\+tab to cycle/i
const TOOL_RUNNING_RE = /\u23BF\s+Running\u2026/u
// A retry's countdown, should a Claude draw it as a status row below its spinner: it ticks while
// nothing arrives. Only such a row: a reply may use the same words.
const RETRY_COUNTDOWN_RE = /^\s*\u23BF\s.*(?:retrying in \d+|attempt \d+\/\d+)/iu

// The spinner's count of tokens received: the only sign of a tool call's input streaming, which
// Claude does not draw ("✻ Zigzagging… (10m 8s · ↓ 1.2k tokens)").
const RECEIVED_TOKENS_RE = /\u2193\s*([\d.,]+k?)\s*tokens/u

// Full-width horizontal divider rules (above and below Claude's composer) change length on resize.
const RULE_ONLY_RE = /^\s*[\u2500-\u257F]+\s*$/u

/** The screen without what moves when no reply does; the spinner keeps only its received tokens. */
export function claudeReplyScreen(lines: readonly string[]): string {
  return lines
    .flatMap((line) => {
      if (SPINNER_LINE_RE.test(line)) {
        const tokens = RECEIVED_TOKENS_RE.exec(line)?.[1]
        return tokens ? [`\u2193 ${tokens}`] : []
      }
      return FOOTER_RE.test(line) ||
        TOOL_RUNNING_RE.test(line) ||
        RETRY_COUNTDOWN_RE.test(line) ||
        RULE_ONLY_RE.test(line)
        ? []
        : [line.trimEnd()]
    })
    .join('\n')
}

// The line Claude leaves when a turn ends ("✻ Cooked for 8m 52s · done 1:31 AM").
const TURN_DONE_RE = /\u00B7\s+done\b/u

/** Claude's last status line says its turn is over: nothing is waiting on the model. */
export function claudeTurnDoneOnScreen(lines: readonly string[]): boolean {
  const status = lines.findLast((line) => SPINNER_LINE_RE.test(line))
  return status !== undefined && TURN_DONE_RE.test(status)
}

/** Claude compacting: its request writes no `api-request` row, so the transcript cannot tell. */
export function claudeCompactingOnScreen(lines: readonly string[]): boolean {
  // Whitespace dropped: a narrow pane wraps the words onto separate rows.
  return /compactingconversation/i.test(lines.join('').replace(/\s+/g, ''))
}

export function claudeToolRunsOnScreen(lines: readonly string[]): boolean {
  return lines.some((line) => TOOL_RUNNING_RE.test(line))
}

/** True when no new reply text appeared; strips whitespace so hard-wrapped reflow stays equal. */
export function replyScreenUnchanged(before: string, after: string, resized: boolean): boolean {
  const prev = before.replace(/\s+/g, '')
  const next = after.replace(/\s+/g, '')
  if (prev === next) {
    return true
  }
  return (
    resized && prev.length > 0 && next.length > 0 && (prev.endsWith(next) || next.endsWith(prev))
  )
}
