import {
  isAntigravityComposerRule,
  isAntigravityIdleComposerBody
} from '../../../shared/terminal/input/antigravity-composer'
import { findAntigravityAnnouncementBannerIndex } from '../terminal/wait/antigravity-readiness-screen'
import { isTerminalWaitWhitespace } from '../terminal/wait/terminal-wait-tail-window'

export const ANTIGRAVITY_BANNER = 'antigravity cli'
const MAX_WRAPPED_MODE_HINT_ROWS = 5

function hasValidComposerTailBoundary(
  lines: readonly { value: string }[],
  index: number,
  span: number
): boolean {
  const after = lines[index + span]?.value
  if (after === undefined) {
    return true
  }
  if (index > 0 && isAntigravityComposerRule(lines[index - 1].value)) {
    return isAntigravityComposerRule(after)
  }
  if (span === 1 && lines[index].value === '>') {
    return true
  }
  return after === '' || isAntigravityComposerRule(after) || after.includes('for shortcuts')
}

/** Row count (1..5) of an idle Antigravity composer starting at `index`, or 0. */
function idleComposerSpanAt(lines: readonly { value: string }[], index: number): number {
  const first = lines[index].value
  if (first === '>') {
    return hasValidComposerTailBoundary(lines, index, 1) ? 1 : 0
  }
  if (!first.startsWith('> ')) {
    return 0
  }
  const candidate = [first]
  if (isAntigravityIdleComposerBody(candidate)) {
    return hasValidComposerTailBoundary(lines, index, 1) ? 1 : 0
  }
  for (
    let offset = 1;
    offset < MAX_WRAPPED_MODE_HINT_ROWS && index + offset < lines.length;
    offset += 1
  ) {
    const next = lines[index + offset].value
    if (!next || next.startsWith('>') || isAntigravityComposerRule(next)) {
      break
    }
    candidate.push(next)
    if (isAntigravityIdleComposerBody(candidate)) {
      return hasValidComposerTailBoundary(lines, index, candidate.length) ? candidate.length : 0
    }
  }
  return 0
}

function isModelRow(line: string): boolean {
  const trimmed = line.trim()
  if (
    !trimmed ||
    trimmed === '>' ||
    isAntigravityComposerRule(trimmed) ||
    trimmed.includes('antigravity cli') ||
    /^resume with -c|^agy --conversation=/i.test(trimmed)
  ) {
    return false
  }
  if (
    trimmed.includes('@') ||
    trimmed.includes('antigravity business') ||
    trimmed.includes('for shortcuts') ||
    trimmed.startsWith('~/') ||
    trimmed.startsWith('/') ||
    /^[a-z]:\\/i.test(trimmed)
  ) {
    return false
  }
  return true
}

/** Cursor-addressed chrome makes row anchors unstable, requiring a whole-tail composer scan. */
export function findAntigravityComposerIndex(normalized: string): number | null {
  const contentStart = normalized.lastIndexOf(ANTIGRAVITY_BANNER)
  if (contentStart === -1) {
    return null
  }

  const lines: { value: string; start: number }[] = []
  let offset = 0
  while (offset <= normalized.length) {
    const lineStart = offset
    const newlineIndex = normalized.indexOf('\n', lineStart)
    const lineEnd = newlineIndex === -1 ? normalized.length : newlineIndex
    let trimmedStart = lineStart
    let trimmedEnd = lineEnd
    while (trimmedStart < trimmedEnd && isTerminalWaitWhitespace(normalized, trimmedStart)) {
      trimmedStart += 1
    }
    while (trimmedEnd > trimmedStart && isTerminalWaitWhitespace(normalized, trimmedEnd - 1)) {
      trimmedEnd -= 1
    }
    if (trimmedStart >= contentStart) {
      lines.push({ value: normalized.slice(trimmedStart, trimmedEnd), start: trimmedStart })
    }
    offset = lineEnd + 1
    if (newlineIndex === -1) {
      break
    }
  }

  let composerStart: number | null = null
  let workspaceBeforeComposer = false
  let workspaceAfterComposer = false
  let modelAfterComposer = false
  for (let index = 0; index < lines.length; index += 1) {
    const span = idleComposerSpanAt(lines, index)
    if (span > 0) {
      composerStart = lines[index].start
      modelAfterComposer = false
      index += span - 1
      continue
    }
    const value = lines[index].value
    const isWorkspace = value.startsWith('~/') || value.startsWith('/') || /^[a-z]:\\/i.test(value)
    if (composerStart === null) {
      workspaceBeforeComposer ||= isWorkspace
    } else {
      workspaceAfterComposer ||= isWorkspace
      modelAfterComposer ||= isModelRow(value)
    }
  }
  if (composerStart === null) {
    return null
  }
  // Menus and startup splashes also retain a caret; only the latest screen can prove readiness.
  const latestScreen = normalized.slice(contentStart)
  if (
    /do you trust|sign in|signing in|not signed in|select a model|collect usage|choose a theme|press enter to continue/.test(
      latestScreen
    ) ||
    findAntigravityAnnouncementBannerIndex(latestScreen) !== null
  ) {
    return null
  }
  if (!workspaceBeforeComposer) {
    return modelAfterComposer ? null : composerStart
  }
  return modelAfterComposer && !workspaceAfterComposer ? null : composerStart
}
