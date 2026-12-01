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

// Claude's composer prompt sits above the footer chrome; everything from it downward is not reply text.
const COMPOSER_PROMPT_RE = /^\s*\u276F(?:\s|$)/u

// A new Claude output block (reply bullet, tool sub-row, spinner, divider, or prompt) ends a wrapped spinner.
const BLOCK_START_RE =
  /^\s*(?:\u23FA|\u23BF|\u276F|[\u00B7\u2722\u2733\u2736\u273B\u273D*\u2726]\s+\S|[\u2500-\u257F]+\s*$)/u

/** Lines above Claude's composer prompt, dropping wrapped composer and footer chrome at any width. */
function linesAboveComposer(lines: readonly string[]): readonly string[] {
  const promptIndex = lines.findLastIndex((line) => COMPOSER_PROMPT_RE.test(line))
  return promptIndex !== -1 ? lines.slice(0, promptIndex) : lines
}

/** The screen without what moves when no reply does; the spinner keeps only its received tokens. */
export function claudeReplyScreen(lines: readonly string[]): string {
  const body = linesAboveComposer(lines)
  const kept: string[] = []
  let i = 0
  while (i < body.length) {
    const line = body[i]
    if (SPINNER_LINE_RE.test(line)) {
      const block = [line.trim()]
      i += 1
      while (i < body.length && body[i].trim() !== '' && !BLOCK_START_RE.test(body[i])) {
        block.push(body[i].trim())
        i += 1
      }
      const tokens = RECEIVED_TOKENS_RE.exec(block.join(' '))?.[1]
      if (tokens) {
        kept.push(`\u2193 ${tokens}`)
      }
      continue
    }
    if (FOOTER_RE.test(line)) {
      // Without a composer prompt on screen, also drop wrapped continuation lines of the footer.
      i += 1
      while (i < body.length && body[i].trim() !== '' && !BLOCK_START_RE.test(body[i])) {
        i += 1
      }
      continue
    }
    if (!TOOL_RUNNING_RE.test(line) && !RETRY_COUNTDOWN_RE.test(line) && !RULE_ONLY_RE.test(line)) {
      kept.push(line.trimEnd())
    }
    i += 1
  }
  return kept.join('\n')
}

// The line Claude leaves when a turn ends ("✻ Cooked for 8m 52s · done 1:31 AM").
const TURN_DONE_RE = /\u00B7\s+done\b/u

/** Claude's last status line (including wrapped continuation rows) says its turn is over. */
export function claudeTurnDoneOnScreen(lines: readonly string[]): boolean {
  const body = linesAboveComposer(lines)
  const start = body.findLastIndex((line) => SPINNER_LINE_RE.test(line))
  if (start === -1) {
    return false
  }
  const block = [body[start].trim()]
  for (let i = start + 1; i < body.length; i++) {
    if (body[i].trim() === '' || BLOCK_START_RE.test(body[i])) {
      break
    }
    block.push(body[i].trim())
  }
  return TURN_DONE_RE.test(block.join(' '))
}

/** Claude compacting: its request writes no `api-request` row, so the transcript cannot tell. */
export function claudeCompactingOnScreen(lines: readonly string[]): boolean {
  // Whitespace dropped: a narrow pane wraps the words onto separate rows.
  return /compactingconversation/i.test(lines.join('').replace(/\s+/g, ''))
}

export function claudeToolRunsOnScreen(lines: readonly string[]): boolean {
  return lines.some((line) => TOOL_RUNNING_RE.test(line))
}
