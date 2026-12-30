import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import {
  antigravityComposerHoldsDraft,
  hasAntigravityIdleComposerBody,
  isAntigravityComposerRule
} from '../../../../shared/terminal/input/antigravity-composer'
import {
  projectedComposerDraft,
  projectTerminalRows,
  restoreProjectedComposerDraft
} from '../../../daemon/emulation/terminal-screen-projection'
import {
  hasAntigravityWorkingComposerBox,
  isAntigravityScreenInputVeto
} from '../wait/antigravity-readiness-screen'
import { readCopilotBarPasteDraft } from '../../../../shared/terminal/input/copilot-composer-draft'
import { readCursorAgentPasteDraft } from '../../../../shared/terminal/input/cursor-agent-composer-draft'
import { readKimiComposerDraft } from '../../../../shared/terminal/input/kimi-composer'
import {
  miniMaxCodeProjectedDraftHolds,
  readMiniMaxCodeComposerDraft
} from '../../../../shared/terminal/input/minimax-code-composer'
import { readOmpComposerDraft } from '../../../../shared/terminal/input/omp-composer'
import { readOpenCodeComposerDraft } from '../../../../shared/terminal/input/opencode-composer'
import { readPiComposerDraft } from '../../../../shared/terminal/input/pi-composer'
import {
  detectTerminalComposerDraft,
  isFramedTerminalComposerEmpty,
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '../../../../shared/terminal/input/terminal-composer-draft'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'

export type DeferredPointerComposerState = 'matched' | 'missing' | 'unreadable'

const MAX_COMPOSER_FOOTER_LINES = 12
const OPENCODE_BOX_GUTTER = '┃'

function hasAntigravityCaret(row: string | undefined): boolean {
  const trimmed = row?.trimStart() ?? ''
  return trimmed === '>' || trimmed.startsWith('> ') || trimmed.startsWith('>\t')
}

function stripAntigravityCaret(row: string): string {
  const trimmed = row.trimStart()
  return hasAntigravityCaret(trimmed) ? trimmed.slice(1).trim() : trimmed.trim()
}

/** Antigravity's cursor-anchored framed `>` composer text: '' when empty, null outside the composer. */
export function readAntigravityComposerDraft(
  context: TerminalCursorContext | null | undefined
): string | null {
  if (!context || context.rows.length === 0) {
    return null
  }
  const cursorIndex = context.rows.length - 1
  let top = cursorIndex
  while (top >= 0 && !isAntigravityComposerRule(context.rows[top])) {
    top -= 1
  }
  const bottom = context.rowsBelow.findIndex(isAntigravityComposerRule)
  if (
    top === -1 ||
    top === cursorIndex ||
    bottom === -1 ||
    !hasAntigravityCaret(context.rows[top + 1])
  ) {
    return null
  }
  const first = stripAntigravityCaret(context.typedRows[top + 1] ?? '')
  const middle = context.typedRows.slice(top + 2).map((row) => row.trim())
  const below = context.typedRowsBelow.slice(0, bottom).map((row) => row.trim())
  return [first, ...middle, ...below].filter((line) => line.length > 0).join('\n')
}

/** Bottom-most framed `>` composer text from projected screen lines (for provider snapshots without cursor context). */
export function readAntigravityComposerDraftFromLines(lines: readonly string[]): string | null {
  const ruleIndices: number[] = []
  for (let index = 0; index < lines.length; index += 1) {
    if (isAntigravityComposerRule(lines[index])) {
      ruleIndices.push(index)
    }
  }
  for (let i = ruleIndices.length - 2; i >= 0; i -= 1) {
    const top = ruleIndices[i]
    const bottom = ruleIndices[i + 1]
    if (lines.length - 1 - bottom > MAX_COMPOSER_FOOTER_LINES) {
      return null
    }
    if (bottom > top + 1 && hasAntigravityCaret(lines[top + 1])) {
      const first = stripAntigravityCaret(lines[top + 1] ?? '')
      const rest = lines.slice(top + 2, bottom).map((line) => line.trim())
      return [first, ...rest].filter((line) => line.length > 0).join('\n')
    }
  }
  return null
}

function isInsideOpenCodeComposerBox(context: TerminalCursorContext): boolean {
  const cursorIndex = context.rows.length - 1
  const column = (context.rows[cursorIndex] ?? '').indexOf(OPENCODE_BOX_GUTTER)
  const inBox = (row: string | undefined): boolean =>
    column !== -1 &&
    !!row &&
    row.startsWith(OPENCODE_BOX_GUTTER, column) &&
    !row.slice(0, column).trim()
  if (context.cursorHidden || !inBox(context.rows[cursorIndex])) {
    return false
  }
  let top = cursorIndex
  while (inBox(context.rows[top - 1])) {
    top -= 1
  }
  let below = 0
  while (inBox(context.rowsBelow[below])) {
    below += 1
  }
  const rows = [
    ...context.typedRows.slice(top, cursorIndex + 1),
    ...context.typedRowsBelow.slice(0, below)
  ].map((row) => row.slice(column + OPENCODE_BOX_GUTTER.length).trim())
  const cursorLine = cursorIndex - top
  const spacer = rows.findLastIndex((row) => !row)
  return cursorLine > 0 && !rows[0] && spacer > cursorLine && spacer < rows.length - 1
}

function readAgentEditorDraft(
  context: TerminalCursorContext | null,
  agent: TerminalAgent | null
): string | null {
  if (agent === 'pi') {
    return readPiComposerDraft(context)
  }
  if (agent === 'kimi') {
    return readKimiComposerDraft(context)
  }
  if (agent === 'minimax-code') {
    return readMiniMaxCodeComposerDraft(context)
  }
  // Why: OMP's other shapes fall back to the standard reader, which knows only the `❯` ones.
  return agent === 'omp' ? readOmpComposerDraft(context) : null
}

/** Tri-state composer draft from a caught-up cursor context: non-empty text, '' when recognised
 *  empty/placeholder, or null when no known composer is recognised on screen. */
export function readRecognizedAgentComposerDraftFromContext(
  context: TerminalCursorContext | null,
  agent: TerminalAgent | null,
  isAntigravity: boolean
): string | null {
  if (!context) {
    return null
  }
  if (isAntigravity) {
    return readAntigravityComposerDraft(context)
  }
  if (agent === 'opencode' || agent === 'opencode2') {
    const draft = readOpenCodeComposerDraft(context)
    if (draft !== null) {
      return draft
    }
    return isInsideOpenCodeComposerBox(context) ? '' : null
  }
  const agentDraft = readAgentEditorDraft(context, agent)
  if (agentDraft !== null) {
    return agentDraft
  }
  const standard =
    detectTerminalComposerDraft(context)?.text ?? readTerminalComposerTypedText(context)
  if (standard !== null) {
    return standard
  }
  return agent === 'copilot' ? readCopilotBarPasteDraft(context) : null
}

/** All the user typed on the agent's input line, '' for none, null when it can't be read whole. */
export function readWholeAgentInputLine(
  context: TerminalCursorContext | null,
  agent: TerminalAgent | null
): string | null {
  if (isFramedTerminalComposerEmpty(context)) {
    return ''
  }
  const painted = detectTerminalComposerDraft(context)?.text
  const typed = readTerminalComposerTypedText(context)
  // A box scrolled out of view reads as painted text, but not as typed text.
  if (painted !== undefined && typed === null) {
    return null
  }
  const line = readRecognizedAgentComposerDraftFromContext(context, agent, agent === 'antigravity')
  // The painted text drops the indentation of its lines.
  return line === painted ? typed : line
}

/** Whether a caught-up cursor rests in a composer of the shape this agent draws, drafted or empty.
 *  Several agents share one shape, so it does not prove which of them drew it. */
export function isCursorInAgentComposer(
  context: TerminalCursorContext | null,
  agent: TerminalAgent
): boolean {
  return (
    readRecognizedAgentComposerDraftFromContext(context, agent, agent === 'antigravity') !== null
  )
}

/** Reads the composer's current draft from a projected screen, preferring cursor context when available. */
export function readAgentComposerDraftFromScreen(
  screen: Pick<RuntimeVisibleTerminalState, 'lines' | 'draft' | 'composerDraft'>,
  context: TerminalCursorContext | null,
  agent: TerminalAgent | null,
  isAntigravity: boolean
): string | undefined {
  if (isAntigravity) {
    return (
      (context
        ? readAntigravityComposerDraft(context)
        : readAntigravityComposerDraftFromLines(screen.lines)) || undefined
    )
  }
  if (agent === 'opencode' || agent === 'opencode2') {
    return (context && readOpenCodeComposerDraft(context)) ?? undefined
  }
  const agentDraft = readAgentEditorDraft(context, agent)
  if (agentDraft !== null) {
    return agentDraft || undefined
  }
  const composerDraft = projectedComposerDraft(screen)
  if (composerDraft !== undefined) {
    return composerDraft
  }
  if (agent === 'cursor') {
    return readCursorAgentPasteDraft(screen.lines) ?? undefined
  }
  return agent === 'copilot' ? (readCopilotBarPasteDraft(context) ?? undefined) : undefined
}

/** Classifies a deferred pointer on a provider-preferred snapshot (no live cursor context). */
export function verifyDeferredPointerOnProviderScreen(
  screen: Pick<RuntimeVisibleTerminalState, 'lines' | 'draft' | 'composerDraft'> | null,
  pointer: string,
  agent: TerminalAgent | null,
  isAntigravity: boolean
): DeferredPointerComposerState {
  if (!screen || !screen.lines.some((line) => line.trim() !== '')) {
    return 'unreadable'
  }
  if (isAntigravity) {
    const agyDraft = readAntigravityComposerDraftFromLines(screen.lines)
    if (agyDraft === null) {
      return 'unreadable'
    }
    return isHeldAgentPromptDraft(agyDraft || undefined, pointer, 0) ? 'matched' : 'missing'
  }
  const composerDraft = projectedComposerDraft(screen)
  if (
    agent === 'opencode' ||
    agent === 'opencode2' ||
    agent === 'pi' ||
    agent === 'omp' ||
    agent === 'kimi' ||
    agent === 'copilot'
  ) {
    return composerDraft && isHeldAgentPromptDraft(composerDraft, pointer, 0)
      ? 'matched'
      : 'unreadable'
  }
  if (
    agent === 'claude' ||
    agent === 'claude-agent-teams' ||
    agent === 'codex' ||
    agent === 'dsh'
  ) {
    return isHeldAgentPromptDraft(composerDraft, pointer, 0) ? 'matched' : 'missing'
  }
  return 'matched'
}

/** True when a provider snapshot (without a live whole-screen model) shows a user draft in the composer. */
export function providerVisibleScreenHasComposerDraft(
  screen: Pick<RuntimeVisibleTerminalState, 'lines' | 'draft' | 'composerDraft'> | null,
  agent: TerminalAgent | null,
  isAntigravity: boolean,
  allowProjectedDraft: boolean
): boolean {
  if (!screen) {
    return false
  }
  if (isAntigravity) {
    return (
      Boolean(readAntigravityComposerDraftFromLines(screen.lines)) &&
      !hasAntigravityIdleComposerBody(screen.lines)
    )
  }
  // Why gate projected draft on driving input: the painted composer can hold a Claude dim
  // suggestion on an untouched reattached pane (#38015).
  return (
    allowProjectedDraft &&
    (agent === 'minimax-code'
      ? miniMaxCodeProjectedDraftHolds(screen.draft)
      : Boolean(projectedComposerDraft(screen)))
  )
}

function isAntigravityVisibleComposerEmpty(lines: readonly string[]): boolean {
  // Reject a newer incomplete composer (`rule` + `> draft`) below an older empty box.
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (isAntigravityComposerRule(lines[index])) {
      if (lines.slice(index + 1).some((row) => hasAntigravityCaret(row))) {
        return false
      }
      break
    }
  }
  return (
    hasAntigravityIdleComposerBody(lines) &&
    !hasAntigravityWorkingComposerBox(lines) &&
    !isAntigravityScreenInputVeto({ lines, alternateScreen: false })
  )
}

/** True only when a provider snapshot proves Antigravity's idle composer is mounted and empty. */
export function isAntigravityProviderComposerEmpty(
  screen: Pick<
    RuntimeVisibleTerminalState,
    'lines' | 'draft' | 'composerDraft' | 'isAlternateScreen'
  > | null
): boolean {
  if (!screen || screen.isAlternateScreen || !screen.lines.some((line) => line.trim() !== '')) {
    return false
  }
  return isAntigravityVisibleComposerEmpty(
    restoreProjectedComposerDraft(screen.lines, projectedComposerDraft(screen))
  )
}

/** True only when a caught-up headless emulator proves Antigravity's idle composer is mounted and empty. */
export function isAntigravityEmulatorComposerEmpty(emulator: {
  isSynchronizedOutput: boolean
  isAlternateScreen: boolean
  getCursorLineContext(): TerminalCursorContext | null
  getVisibleRows(): Parameters<typeof projectTerminalRows>[0]
}): boolean {
  if (emulator.isSynchronizedOutput || emulator.isAlternateScreen) {
    return false
  }
  const cursor = emulator.getCursorLineContext()
  if (
    !cursor ||
    readAntigravityComposerDraft(cursor) === null ||
    antigravityComposerHoldsDraft(cursor)
  ) {
    return false
  }
  return isAntigravityVisibleComposerEmpty(projectTerminalRows(emulator.getVisibleRows()).lines)
}
