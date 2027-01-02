import type { RuntimeTerminalRowMetadata } from '#shared/terminal/runtime/runtime-terminal-contracts'

/** Reading terminal Claude's screen for a reply that may still be streaming. Claude fires no hook
 *  and writes no transcript line until a block ends (probe 2026-11-21, 2.1.330), but draws the reply
 *  as it arrives; its spinner, footer and a running tool's timer move whether or not a reply does. */

// Claude's spinner and status line: a glyph, then its words ("✻ Waiting for API response · …").
const SPINNER_LINE_RE = /^\s*[\u00B7\u2722\u2733\u2736\u273B\u273D*\u2726]\s+\S/u
const DOT_CONTINUATION_RE = /^\s*\u00B7\s+\S/u
const ACTIVE_STATUS_RE = /\u2026|\.\.\.|waiting for|will retry|retrying/iu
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

/** Reconstruct logical lines when terminal wrap metadata is available so narrow wraps never split words. */
export function unwrapTerminalLines(
  lines: readonly string[],
  tailRows?: readonly RuntimeTerminalRowMetadata[]
): string[] {
  if (!tailRows || tailRows.length !== lines.length) {
    return [...lines]
  }
  const logical: string[] = []
  let pendingTrailingSpace = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const meta = tailRows[i]
    if (logical.length > 0 && meta.wrapped) {
      logical[logical.length - 1] += (pendingTrailingSpace ? ' ' : '') + line
    } else {
      logical.push(line)
    }
    pendingTrailingSpace = meta.trailingSpaces > 0
  }
  return logical
}

/** Lines above Claude's composer prompt, dropping wrapped composer and footer chrome at any width. */
function linesAboveComposer(
  lines: readonly string[],
  tailRows?: readonly RuntimeTerminalRowMetadata[]
): readonly string[] {
  const logical = tailRows ? unwrapTerminalLines(lines, tailRows) : lines
  const promptIndex = logical.findLastIndex((line) => COMPOSER_PROMPT_RE.test(line))
  return promptIndex !== -1 ? logical.slice(0, promptIndex) : logical
}

/** The screen without what moves when no reply does; the spinner keeps only its received tokens. */
export function claudeReplyScreen(
  lines: readonly string[],
  tailRows?: readonly RuntimeTerminalRowMetadata[]
): string {
  const body = linesAboveComposer(lines, tailRows)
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
      // Join without a separator so soft-wrapped words ("t" + "okens)") stay intact when wrap metadata is absent.
      const tokens = RECEIVED_TOKENS_RE.exec(block.join(''))?.[1]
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
const TURN_DONE_RE = /\u00B7\s*done\b/u

/** Claude's last status line (including wrapped continuation rows) says its turn is over.
 *  When `logical` is true (or `tailRows` are supplied), lines are already unwrapped so a distinct
 *  subsequent status row is never merged with an earlier turn's done line. */
export function claudeTurnDoneOnScreen(
  lines: readonly string[],
  options?: { logical?: boolean; tailRows?: readonly RuntimeTerminalRowMetadata[] }
): boolean {
  const alreadyLogical = options?.logical === true || options?.tailRows !== undefined
  const body = linesAboveComposer(lines, options?.tailRows)
  let start = body.findLastIndex((line) => SPINNER_LINE_RE.test(line))
  if (start === -1) {
    return false
  }
  if (!alreadyLogical) {
    // Without wrap metadata, a wrapped "· 1 shell still running" continuation starts with "· " and
    // looks like a spinner row; walk back across continuation rows to the leading status row, but
    // never across an active spinner/retry status.
    while (
      start > 0 &&
      DOT_CONTINUATION_RE.test(body[start]) &&
      !ACTIVE_STATUS_RE.test(body[start])
    ) {
      let prev = start - 1
      while (prev > 0 && body[prev].trim() !== '' && !BLOCK_START_RE.test(body[prev])) {
        prev -= 1
      }
      if (!SPINNER_LINE_RE.test(body[prev])) {
        break
      }
      start = prev
    }
  }
  const block = [body[start].trim()]
  for (let i = start + 1; i < body.length; i++) {
    if (body[i].trim() === '') {
      break
    }
    if (BLOCK_START_RE.test(body[i])) {
      if (!alreadyLogical && DOT_CONTINUATION_RE.test(body[i]) && !ACTIVE_STATUS_RE.test(body[i])) {
        block.push(body[i].trim())
        continue
      }
      break
    }
    block.push(body[i].trim())
  }
  return TURN_DONE_RE.test(block.join('')) || TURN_DONE_RE.test(block.join(' '))
}

// 2.1.358 on screen: "\u25CF Inferring\u2026 (19s)" with reduced motion, else a spinner glyph; a reply's bullet is alike.
const STATUS_OR_REPLY_RE = /^\s*[\u00B7\u2722\u2733\u2736\u273B\u273D*\u2726\u25CF\u23FA]\s+\S/u
const RUNNING_STATUS_RE = /(?:\u2026|\.\.\.)\s*(?:\(|$)/u

/** A turn still runs: its status is the last block above the composer, or the footer offers to stop it.
 *  Both, because vim keys hide the footer's offer and a narrow pane wraps the status. */
export function claudeTurnRunsOnScreen(lines: readonly string[]): boolean {
  const body = linesAboveComposer(lines)
  return (
    /esc to interrupt/i.test(lines.slice(body.length).join(' ')) ||
    RUNNING_STATUS_RE.test(body.findLast((line) => STATUS_OR_REPLY_RE.test(line)) ?? '')
  )
}

/** Claude compacting: its request writes no `api-request` row, so the transcript cannot tell. */
export function claudeCompactingOnScreen(lines: readonly string[]): boolean {
  // Whitespace dropped: a narrow pane wraps the words onto separate rows.
  return /compactingconversation/i.test(lines.join('').replace(/\s+/g, ''))
}

export function claudeToolRunsOnScreen(lines: readonly string[]): boolean {
  return lines.some((line) => TOOL_RUNNING_RE.test(line))
}

// Claude's count of background work in its footer ("· 2 shells ·", "· 1 monitor").
const BACKGROUND_SHELLS_RE = /\u00B7\s*\d+\s+(?:shells?|monitors?)\b/u
// The shortcut list `?` shows in place of the footer.
const SHORTCUTS_HELP_RE = /^\s+! for (?:shell|bash) mode\b/
// A pane too narrow for the footer cuts its last row inside the count ("· 1 she").
const CUT_COUNT_RE =
  /\u00B7(?:\s*\d+(?:\s+(?:s|sh|she|shel|shell|m|mo|mon|moni|monit|monito|monitor))?)?$/u

// A shell prompt's end, as a shell left under the footer of a Claude that exited paints it.
const SHELL_PROMPT_END_RE = /[$#%]\s*$/

/** Rows below Claude's composer; null when no composer is on screen or a shell sits under its footer.
 *  A turn-end line above keeps its old count. */
function claudeFooterRows(
  screenLines: readonly string[],
  tailRows?: readonly RuntimeTerminalRowMetadata[]
): string[] | null {
  const lines = unwrapTerminalLines(screenLines, tailRows)
  const promptIndex = lines.findLastIndex((line) => COMPOSER_PROMPT_RE.test(line))
  const composerEnd = lines.findLastIndex((line) => RULE_ONLY_RE.test(line))
  if (promptIndex === -1 || composerEnd < promptIndex) {
    return null
  }
  const footer = lines.slice(composerEnd + 1).filter((line) => line.trim() !== '')
  // Claude indents its footer; a row that is not indented, or ends like a prompt, is a shell under the footer it left.
  return footer.every((line) => /^\s/.test(line)) && !SHELL_PROMPT_END_RE.test(footer.at(-1) ?? '')
    ? footer
    : null
}

/** Claude's footer still counts background shells or monitors. */
export function claudeBackgroundShellsOnScreen(
  screenLines: readonly string[],
  tailRows?: readonly RuntimeTerminalRowMetadata[]
): boolean {
  const footer = claudeFooterRows(screenLines, tailRows)
  return footer !== null && BACKGROUND_SHELLS_RE.test(footer.join(' '))
}

/** Claude's footer cannot show its count: the `?` shortcut list replaces it, or the pane cuts it short. */
export function claudeFooterHidesShellCount(
  screenLines: readonly string[],
  tailRows?: readonly RuntimeTerminalRowMetadata[]
): boolean {
  const footer = claudeFooterRows(screenLines, tailRows)
  return (
    footer !== null &&
    (footer.some((line) => SHORTCUTS_HELP_RE.test(line)) ||
      CUT_COUNT_RE.test(footer.at(-1)?.trimEnd() ?? ''))
  )
}
