import { createInterface } from 'node:readline'
import { basename, dirname } from 'node:path'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FileWithMtime } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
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
 * One Doubao session, as Orca materialises it from `doubao --export <id>`: a header row naming the
 * session, then one `{query, response}` row per turn. Doubao's own folders hold no transcript, so
 * the export is the only readable form.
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

export function consumeDoubaoSessionLine(state: DoubaoSessionParseState, line: string): void {
  const record = parseJsonObject(line)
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

  if (typeof record.query !== 'string' && typeof record.response !== 'string') {
    return
  }
  if (typeof record.query === 'string' && record.query.trim()) {
    addSessionText(accumulator, {
      role: 'user',
      text: record.query,
      timestamp: record.timestamp,
      seedFirstUserPrompt: true
    })
    accumulator.messageCount += 1
    state.firstUserTitle ??= normalizeTitleText(record.query)
  }
  if (typeof record.response === 'string' && record.response.trim()) {
    addSessionText(accumulator, {
      role: 'assistant',
      text: record.response,
      timestamp: record.timestamp
    })
    accumulator.messageCount += 1
  }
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
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  const lines = createInterface({
    input: openTranscriptReadStream(file.path, { encoding: 'utf-8' }, 'scan'),
    crlfDelay: Infinity
  })
  const state = createDoubaoSessionParseState(file, messages)
  for await (const line of lines) {
    consumeDoubaoSessionLine(state, line)
  }
  return finalizeDoubaoSessionParseState(state, platform)
}
