import { englishTranslate } from '../../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../../runtime/construction/runtime-desktop-surface'
import { createImportedForkTip } from '../../agent-session-journal/history-import/imported-fork-tip'
import type {
  OpenCodeForkTipEvent,
  OpenCodeTranscriptItem,
  OpenCodeTranscriptPage,
  OpenCodeTranscriptSignal
} from './transcript-opencode-sqlite-query'
import {
  OPENCODE_CAPTURE_RECORD_LIMIT,
  OPENCODE_CAPTURE_TEXT_LIMIT
} from '../../../ai-vault/scanners/opencode/sqlite/opencode-transcript-capture-limits'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { ReadTranscriptResult } from '../../transcript-reader'
import {
  readOpenCodeTranscriptPageViaWorker,
  readOpenCodeTranscriptSignalViaWorker
} from '../../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import { discoverOpenCodeTranscriptDatabase } from './transcript-opencode-database'
import { DESKTOP_READ_WINDOW } from '../../transcript-watching/transcript-watch-contract'
import { openCodeTranscriptPageLimit } from '../../../../shared/agent-session/lifecycle/provider-handles/opencode-transcript-page-limit'

export type OpenCodeTranscriptDeps = {
  resolveDbPath?: (
    sessionId?: string,
    signal?: AbortSignal,
    agent?: 'zcode'
  ) => Promise<string | null>
  readSignal?: (
    dbPath: string,
    sessionId: string,
    signal?: AbortSignal,
    agent?: 'zcode'
  ) => Promise<OpenCodeTranscriptSignal | null>
  readPage?: (
    args: {
      dbPath: string
      sessionId: string
      limit: number
      beforeMessageRowId?: number
      agent?: 'zcode'
    },
    signal?: AbortSignal
  ) => Promise<OpenCodeTranscriptPage | null>
}

export function resolveOpenCodeTranscriptDbPath(sessionId?: string): Promise<string | null> {
  return discoverOpenCodeTranscriptDatabase(sessionId)
}

export const openCodeTranscriptDefaultDeps: Required<OpenCodeTranscriptDeps> = {
  resolveDbPath: discoverOpenCodeTranscriptDatabase,
  readSignal: (dbPath, sessionId, signal, agent) =>
    readOpenCodeTranscriptSignalViaWorker({ dbPath, sessionId, agent }, signal),
  readPage: (args, signal) => readOpenCodeTranscriptPageViaWorker(args, signal)
}

export type OpenCodeTailResult =
  | { messages: NativeChatMessage[]; hasMore: boolean; beforeOffset: number }
  | { error: string; notFound?: true }

function transcriptUnavailableError(): { error: string; notFound: true } {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return {
    error: translate('components.native-chat.transcript.unavailable', 'Transcript unavailable'),
    notFound: true
  }
}

export async function readOpenCodeNativeChatTranscriptTail(
  args: { sessionId: string; limit: number; beforeOffset?: number; agent?: 'zcode' },
  deps: OpenCodeTranscriptDeps = {},
  signal?: AbortSignal
): Promise<OpenCodeTailResult> {
  const limit = openCodeTranscriptPageLimit(args.limit > 0 ? args.limit : DESKTOP_READ_WINDOW)
  try {
    const dbPath = await (deps.resolveDbPath ?? openCodeTranscriptDefaultDeps.resolveDbPath)(
      args.sessionId,
      signal,
      args.agent
    )
    if (!dbPath) {
      return transcriptUnavailableError()
    }
    const page = await (deps.readPage ?? openCodeTranscriptDefaultDeps.readPage)(
      {
        dbPath,
        sessionId: args.sessionId,
        limit,
        ...(args.beforeOffset !== undefined ? { beforeMessageRowId: args.beforeOffset } : {}),
        ...(args.agent ? { agent: args.agent } : {})
      },
      signal
    )
    if (!page) {
      return transcriptUnavailableError()
    }
    return {
      messages: page.items.map((item) => item.message),
      hasMore: page.hasMore,
      beforeOffset: page.beforeMessageRowId ?? 0
    }
  } catch (err) {
    return { error: errorMessage(err) }
  }
}

export async function readOpenCodeNativeChatTranscriptFull(
  sessionId: string,
  deps: OpenCodeTranscriptDeps = {},
  signal?: AbortSignal,
  agent?: 'zcode'
): Promise<ReadTranscriptResult> {
  // Reverse newest-first windows while preserving order inside each page.
  const pages: OpenCodeTranscriptItem[][] = []
  const forkPages: OpenCodeForkTipEvent[][] = []
  let records = 0
  let bytes = 0
  let cursor: number | undefined
  let sourceEmpty = false
  try {
    const dbPath = await (deps.resolveDbPath ?? openCodeTranscriptDefaultDeps.resolveDbPath)(
      sessionId,
      signal,
      agent
    )
    if (!dbPath) {
      return transcriptUnavailableError()
    }
    const readPage = deps.readPage ?? openCodeTranscriptDefaultDeps.readPage
    for (;;) {
      const page = await readPage(
        {
          dbPath,
          sessionId,
          limit: 500,
          ...(cursor !== undefined ? { beforeMessageRowId: cursor } : {}),
          ...(agent ? { agent } : {})
        },
        signal
      )
      if (!page) {
        if (cursor === undefined) {
          return transcriptUnavailableError()
        }
        break
      }
      if (pages.length === 0) {
        sourceEmpty = page.beforeMessageRowId === null && !page.hasMore
      }
      pages.push(page.items)
      forkPages.push(
        page.forkTip ??
          page.items.map((item) => ({
            id: item.message.id,
            role: item.message.role,
            terminal: false
          }))
      )
      records += page.items.length
      bytes += Buffer.byteLength(JSON.stringify(page.items))
      if (records > OPENCODE_CAPTURE_RECORD_LIMIT || bytes > OPENCODE_CAPTURE_TEXT_LIMIT) {
        throw new Error('OpenCode transcript exceeds its full read limit')
      }
      if (!page.hasMore || page.beforeMessageRowId == null || page.beforeMessageRowId === cursor) {
        break
      }
      cursor = page.beforeMessageRowId
    }
  } catch (err) {
    return { error: errorMessage(err) }
  }
  const items = pages.toReversed().flat()
  const forkTip = createImportedForkTip()
  for (const event of forkPages.toReversed().flat()) {
    forkTip.observe(event.id, event.role, event.terminal)
  }
  return {
    messages: items.map((item) => item.message),
    sourceEmpty,
    forkTipItemIds: forkTip.settledItems()
  }
}
