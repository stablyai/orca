import { TUI_AGENT_DISPLAY_NAMES } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import { header, markerLines } from './acp-folder-context-markers'

/** The agent name folder-context files use for Mistral Vibe. */
export const VIBE_AGENT_NAME = TUI_AGENT_DISPLAY_NAMES['mistral-vibe']

/** For Mistral Vibe, the range of a file that is exactly Orca's header line, a blank line and
 *  Orca's block pairs — stacked blocks included — plus optional trailing whitespace, nothing
 *  else. Only that range is ever replaced or removed, and the file is deleted only when nothing
 *  but whitespace follows it, so a cloned repo's file carrying the (public, in-source) header
 *  prefix but its own content is never replaced or deleted whole. Residual, documented: a file
 *  byte-identical to Orca's own output is indistinguishable without a nonce and is deleted
 *  whole. Other agents keep the legacy rule: the header alone marks an Orca-written file. */
export function vibeOwnedRange(existing: string): { start: number; end: number } | null {
  const prefix = `${header(VIBE_AGENT_NAME)}\n\n`
  if (!existing.startsWith(prefix)) {
    return null
  }
  // One lazy marker scan, O(n) even for marker-dense files: blocks are complete begin/end pairs
  // and each begin must start exactly where the previous pair ended.
  let offset = prefix.length
  let end = 0
  const marks = markerLines(existing)
  let next = marks.next()
  while (!next.done && next.value.kind === 'begin' && next.value.index === offset) {
    const after = marks.next()
    if (after.done || after.value.kind !== 'end') {
      break
    }
    end = after.value.end
    // The marker line's \n (the match consumed a trailing \r) is the line break.
    offset = end + (existing.charCodeAt(end) === 10 ? 1 : 0)
    next = marks.next()
  }
  return end > 0 && existing.slice(offset).trim() === '' ? { start: 0, end } : null
}
