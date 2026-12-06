import { createInterface } from 'node:readline'
import { basename, dirname } from 'node:path'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FileWithMtime } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionText } from '../../parsing/session-scanner-messages'
import { parseJsonObject } from '../../parsing/session-json-object'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'

type ParserSessionOptions = {
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
}

/**
 * One Doubao session, as the exporter writes it beside the session's folder: a header row naming
 * the session, then one `{query, response}` row per turn. Doubao's own folders hold no transcript,
 * so this file is the only readable form. A file that is a bare `--export` array is read the same
 * way, so either shape lists.
 */
export type DoubaoSessionParseState = {
  accumulator: ReturnType<typeof createAccumulator>
  headerTitle: string | null
  firstUserTitle: string | null
}

/** Session folders are named by Doubao's session id; the export file inside is always the same. */
export function doubaoSessionId(filePath: string): string {
  const folder = basename(dirname(filePath))
  return folder === '' || folder === '.' ? basename(filePath, '.jsonl') : folder
}

export function createDoubaoSessionParseState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): DoubaoSessionParseState {
  return {
    accumulator: createAccumulator({
      agent: 'doubao',
      file,
      sessionId: doubaoSessionId(file.path),
      messages
    }),
    headerTitle: null,
    firstUserTitle: null
  }
}

function consumeTurn(state: DoubaoSessionParseState, turn: Record<string, unknown>): void {
  const { accumulator } = state
  if (typeof turn.query === 'string' && turn.query.trim()) {
    addSessionText(accumulator, {
      role: 'user',
      text: turn.query,
      timestamp: turn.timestamp,
      seedFirstUserPrompt: true
    })
    accumulator.messageCount += 1
    state.firstUserTitle ??= normalizeTitleText(turn.query)
  }
  if (typeof turn.response === 'string' && turn.response.trim()) {
    addSessionText(accumulator, {
      role: 'assistant',
      text: turn.response,
      timestamp: turn.timestamp
    })
    accumulator.messageCount += 1
  }
}

function parseDoubaoExportArray(text: string): unknown[] | null {
  if (!text.trimStart().startsWith('[')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Consumes each turn of a bare `--export` array, awaiting the sink between turns so a large
 *  array cannot queue the whole transcript ahead of the indexing budget. */
async function consumeDoubaoTurns(
  state: DoubaoSessionParseState,
  turns: unknown[],
  messages?: TranscriptMessageSink
): Promise<void> {
  for (const turn of turns) {
    const record = parseJsonObject(JSON.stringify(turn))
    if (record) {
      consumeTurn(state, record)
    }
    await (messages?.drain?.() ?? Promise.resolve())
  }
}

export function consumeDoubaoSessionLine(state: DoubaoSessionParseState, line: string): void {
  const trimmed = line.trim()
  if (!trimmed) {
    return
  }
  // `doubao --export` prints a bare array; the exporter writes the same turns as rows.
  if (trimmed.startsWith('[')) {
    let turns: unknown
    try {
      turns = JSON.parse(trimmed)
    } catch {
      return
    }
    if (!Array.isArray(turns)) {
      return
    }
    for (const turn of turns) {
      const record = parseJsonObject(JSON.stringify(turn))
      if (record) {
        consumeTurn(state, record)
      }
    }
    return
  }

  const record = parseJsonObject(trimmed)
  if (!record) {
    return
  }
  const { accumulator } = state

  if (typeof record.orcaExport === 'number') {
    if (typeof record.sessionId === 'string' && record.sessionId.trim()) {
      accumulator.sessionId = record.sessionId.trim()
    }
    if (typeof record.title === 'string' && record.title.trim()) {
      state.headerTitle = record.title.trim()
    }
    if (typeof record.cwd === 'string' && record.cwd.trim()) {
      accumulator.cwd = record.cwd.trim()
    }
    if (typeof record.updatedAt === 'string') {
      updateTimeline(accumulator, record.updatedAt)
    }
    return
  }

  consumeTurn(state, record)
}

export function finalizeDoubaoSessionParseState(
  state: DoubaoSessionParseState,
  platform: NodeJS.Platform,
  options: ParserSessionOptions = {}
): AiVaultSession | null {
  const snapshot: DoubaoSessionParseState = {
    accumulator: {
      ...state.accumulator,
      previewMessages: [...state.accumulator.previewMessages]
    },
    headerTitle: state.headerTitle,
    firstUserTitle: state.firstUserTitle
  }
  snapshot.accumulator.fallbackTitle = snapshot.headerTitle ?? snapshot.firstUserTitle
  return finalizeSession(snapshot.accumulator, platform, options)
}

export async function parseDoubaoSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  const input = openTranscriptReadStream(file.path, { encoding: 'utf-8' }, 'scan')
  const lines = createInterface({ input, crlfDelay: Infinity })
  const state = createDoubaoSessionParseState(file, messages)
  // A bare `--export` array can span lines, so it is held until it parses; the JSONL export
  // writes one turn per line and never starts with `[`.
  let arrayLines: string[] | null = null
  try {
    for await (const line of lines) {
      throwIfAiVaultScanCancelled(signal)
      if (arrayLines) {
        arrayLines.push(line)
        continue
      }
      if (line.trimStart().startsWith('[')) {
        arrayLines = [line]
        continue
      }
      consumeDoubaoSessionLine(state, line)
      // Background indexing discards its byte budget, so bound the queue on every line.
      await (messages?.drain?.() ?? Promise.resolve())
    }
    if (arrayLines) {
      const text = arrayLines.join('\n')
      const turns = parseDoubaoExportArray(text)
      if (turns) {
        await consumeDoubaoTurns(state, turns, messages)
      } else {
        consumeDoubaoSessionLine(state, text)
      }
    }
  } finally {
    lines.close()
    // `close()` stops the interface; the file handle is the stream's to release.
    input.destroy()
  }
  throwIfAiVaultScanCancelled(signal)
  return finalizeDoubaoSessionParseState(state, platform)
}
