import { isClaudePastedTextChipDraft } from '../../../shared/agent-launch/startup/claude-pasted-text-chip'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isSpinnerFrameGlyph } from '../../../shared/agent-status/title/agent-decorative-title-signature'
import { CLAUDE_IDLE } from '../../../shared/agent-status/title/agent-title-glyphs'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  readTranscriptSlice,
  transcriptFileStat
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'

// Claude appends `custom-title` on each /rename, so the latest one sits near the end.
const TRANSCRIPT_TAIL_BYTES = 256 * 1024

export type ClaudeTerminalStatusRow = Pick<
  AgentStatusIpcPayload,
  'paneKey' | 'agentType' | 'structuredHost' | 'providerSessionOnly'
>

/** Sole terminal Claude pane in `tabId`; null when none or several Claude panes share the tab. */
export function soleClaudePaneForTab(
  rows: readonly ClaudeTerminalStatusRow[],
  tabId: string
): string | null {
  const panes = new Set<string>()
  for (const row of rows) {
    if (
      row.agentType === 'claude' &&
      !row.structuredHost &&
      !row.providerSessionOnly &&
      parsePaneKey(row.paneKey)?.tabId === tabId
    ) {
      panes.add(row.paneKey)
    }
  }
  return panes.size === 1 ? ([...panes][0] ?? null) : null
}

/** Newest Claude transcript path reported for a pane; null when none has been reported yet. */
export function newestClaudeTranscriptPath(
  rows: readonly Pick<AgentStatusIpcPayload, 'agentType' | 'providerSession' | 'receivedAt'>[]
): string | null {
  let newest: { at: number; path: string } | null = null
  for (const row of rows) {
    const path = row.agentType === 'claude' ? row.providerSession?.transcriptPath : undefined
    if (path && (!newest || row.receivedAt > newest.at)) {
      newest = { at: row.receivedAt, path }
    }
  }
  return newest?.path ?? null
}

/** One line, as `/rename` takes it; null when nothing is left to name. */
export function normalizeClaudeSessionName(name: string | null | undefined): string | null {
  // Control characters (e.g. ^C) would act on Claude's prompt instead of naming the session.
  const normalized = name?.replace(/[\p{Cc}\s]+/gu, ' ').trim()
  return normalized ? normalized : null
}

export function claudeRenameCommand(name: string): string {
  return `/rename ${name}`
}

const EXPECTED_RENAME_REFUSALS = new Set([
  'agent_not_in_foreground',
  'terminal_handle_stale',
  'claude_session_name_sync_stale',
  'claude_composer_busy',
  'claude_composer_unavailable',
  'claude_composer_changed'
])

export function isExpectedClaudeRenameRefusal(code: string): boolean {
  return EXPECTED_RENAME_REFUSALS.has(code)
}

/** Checks the composer's typed text before paste (`pasted = false`) and before Enter (`pasted = true`).
 *  `null` means the screen or composer could not be verified. */
export function verifyClaudeRenameDraft(
  rawDraft: string | null,
  name: string,
  pasted: boolean
): void {
  if (rawDraft === null) {
    // Never retry after paste; pre-paste unavailability retries within the hold deadline.
    throw new Error(pasted ? 'claude_composer_changed' : 'claude_composer_unavailable')
  }
  const draft = rawDraft.replace(/\s+/g, ' ').trim()
  if (pasted) {
    const command = claudeRenameCommand(name)
    if (draft !== command && !isClaudePastedTextChipDraft(draft, command)) {
      throw new Error('claude_composer_changed')
    }
    return
  }
  if (draft) {
    throw new Error('claude_composer_busy')
  }
}

/** The name a Claude window title shows, without its one-glyph status prefix (spinner frames share it). */
export function claudeTitleName(title: string): string {
  const shown = title.trim()
  const match = /^(\S) +(.+)$/u.exec(shown)
  return match && isClaudeStatusGlyph(match[1]) ? match[2] : shown
}

// Only Claude's own idle and spinner glyphs: a name like `# urgent` keeps its punctuation.
function isClaudeStatusGlyph(glyph: string): boolean {
  return glyph === CLAUDE_IDLE || isSpinnerFrameGlyph(glyph.codePointAt(0) ?? 0)
}

/** Claude's window title is the session name, optionally behind a one-glyph status prefix. */
export function claudeTitleShowsName(title: string, name: string): boolean {
  return title.trim() === name || claudeTitleName(title) === name
}

/** The session's newest `/rename`, read from the transcript tail; null when it has none yet. */
export function latestClaudeCustomTitle(transcriptTail: string): string | null {
  const lines = transcriptTail.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (!line?.includes('"custom-title"')) {
      continue
    }
    try {
      const entry: unknown = JSON.parse(line)
      if (
        entry &&
        typeof entry === 'object' &&
        'type' in entry &&
        entry.type === 'custom-title' &&
        'customTitle' in entry &&
        typeof entry.customTitle === 'string'
      ) {
        return normalizeClaudeSessionName(entry.customTitle)
      }
    } catch {
      // A torn or partial line; an earlier rename may still be whole.
    }
  }
  return null
}

export async function readClaudeTranscriptCustomTitle(
  transcriptPath: string
): Promise<string | null> {
  const { size } = await transcriptFileStat(transcriptPath, 'exact')
  if (size === 0) {
    return null
  }
  const position = Math.max(0, size - TRANSCRIPT_TAIL_BYTES)
  const tail = await readTranscriptSlice(transcriptPath, position, size - position, 'exact')
  return latestClaudeCustomTitle(tail.toString('utf8'))
}
