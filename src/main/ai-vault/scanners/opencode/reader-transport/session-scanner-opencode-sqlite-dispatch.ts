import {
  closeCachedAntigravitySummaryDb,
  queryCachedAntigravitySummaryTitles,
  queryCachedAntigravitySummaryWorkspaces
} from '../../antigravity/session-scanner-antigravity-summaries-db-cache'
import {
  listDevinSqliteSessions,
  parseDevinSqliteSession,
  captureDevinSqliteSession
} from '../../devin/session-scanner-devin-sqlite'
import { readOpenCode2ForkCoverage } from '../../../../native-chat/transcript-history/opencode/transcript-opencode2-fork-coverage'
import { readOpenCodeDatabase } from '../sqlite/session-scanner-opencode-sqlite-open'
import {
  readOpenCodeTranscriptPage,
  readOpenCodeTranscriptSignal
} from '../../../../native-chat/transcript-history/opencode/transcript-opencode-sqlite-query'
import { errorMessage } from '#shared/errors/error-message'
import type { SqliteSessionAgent } from '#shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { captureOpenCodeSqliteSession } from '../sqlite/session-scanner-opencode-sqlite-capture'
import {
  listOpenCodeSqliteSessions,
  readStoredOpenCodeSessionIds
} from '../sqlite/session-scanner-opencode-sqlite-list'
import { parseOpenCodeSqliteSession } from '../sqlite/session-scanner-opencode-sqlite'
import { listOpenCode2SqliteSessions } from '../../opencode2/session-scanner-opencode2-sqlite-list'
import {
  captureOpenCode2SqliteSession,
  parseOpenCode2SqliteSession
} from '../../opencode2/session-scanner-opencode2-sqlite'
import {
  hasHermesSession,
  readHermesChatTranscript,
  readHermesChatTranscriptWithAliases
} from '../../../../native-chat/transcript-history/hermes/transcript-hermes-sqlite'
import {
  captureHermesSqliteSession,
  listHermesSqliteSessions,
  parseHermesSqliteSession
} from '../../hermes/session-scanner-hermes-sqlite'
import type {
  CodexMarkdownReadArgs,
  OpenCodeSqliteWorkerRequest,
  OpenCodeSqliteWorkerResponse
} from './session-scanner-opencode-sqlite-worker-protocol'
import {
  listOpenCodeSqliteSessionsCached,
  readStoredOpenCodeSessionIdsCached
} from './session-scanner-opencode-sqlite-discovery-cache'

import { readSqliteConversationMarkdown } from '../../../transcripts/sqlite-conversation-markdown'
import { withFullFirstUserPromptCapture } from '../../../prompts/session-scanner-first-user-prompt-capture'

const historyReaders = {
  opencode: {
    list: listOpenCodeSqliteSessions,
    parse: parseOpenCodeSqliteSession,
    capture: captureOpenCodeSqliteSession
  },
  opencode2: {
    list: listOpenCode2SqliteSessions,
    parse: parseOpenCode2SqliteSession,
    capture: captureOpenCode2SqliteSession
  },
  hermes: {
    list: listHermesSqliteSessions,
    parse: parseHermesSqliteSession,
    capture: captureHermesSqliteSession
  },
  devin: {
    list: listDevinSqliteSessions,
    parse: parseDevinSqliteSession,
    capture: captureDevinSqliteSession
  }
}

export async function handleOpenCodeSqliteRequest(
  request: OpenCodeSqliteWorkerRequest,
  readGuestCodex?: (args: CodexMarkdownReadArgs) => Promise<string>
): Promise<OpenCodeSqliteWorkerResponse> {
  try {
    if (request.kind === 'codex-conversation-markdown') {
      if (!readGuestCodex) {
        throw new Error('Codex file exports require the guest process.')
      }
      return { id: request.id, ok: true, value: await readGuestCodex(request) }
    }
    if (
      request.kind === 'conversation-markdown' ||
      request.kind === 'imported-conversation-markdown'
    ) {
      return { id: request.id, ok: true, value: readSqliteConversationMarkdown(request) }
    }
    if (request.kind === 'fork-coverage') {
      const value = readOpenCodeDatabase({
        dbPath: request.dbPath,
        read: (db) => readOpenCode2ForkCoverage(db, request.sessionId, request.sourceSessionId)
      })
      return { id: request.id, ok: true, value }
    }
    if (request.kind === 'stored-session-ids') {
      const value = readStoredOpenCodeSessionIdsCached({
        dbPath: request.dbPath,
        sessionIds: request.sessionIds,
        readIds: readStoredOpenCodeSessionIds
      })
      return { id: request.id, ok: true, value }
    }
    if (request.kind === 'antigravity-summary-workspaces') {
      const value = queryCachedAntigravitySummaryWorkspaces(request.dbPath, request.conversationIds)
      return { id: request.id, ok: true, value }
    }
    if (request.kind === 'antigravity-summary-workspaces-close') {
      closeCachedAntigravitySummaryDb(request.dbPath)
      return { id: request.id, ok: true, value: null }
    }
    if (request.kind === 'antigravity-summary-titles') {
      const value = queryCachedAntigravitySummaryTitles(request.dbPath, request.conversationIds)
      return { id: request.id, ok: true, value }
    }
    if (request.kind === 'hermes-history') {
      return {
        id: request.id,
        ok: true,
        value: request.includeAliases
          ? readHermesChatTranscriptWithAliases(request)
          : readHermesChatTranscript(request)
      }
    }
    if (request.kind === 'hermes-exists') {
      return { id: request.id, ok: true, value: { exists: hasHermesSession(request) } }
    }
    if (request.kind === 'native-page' || request.kind === 'native-signal') {
      const value =
        request.kind === 'native-signal'
          ? readOpenCodeTranscriptSignal(request.dbPath, request.sessionId, request.agent)
          : readOpenCodeTranscriptPage({ ...request, limit: request.limit ?? 50 })
      return { id: request.id, ok: true, value }
    }
    const agent = request.agent === 'zcode' ? 'zcode' : 'opencode'
    const listAgent: SqliteSessionAgent = request.agent ?? 'opencode'
    const reader =
      historyReaders[request.agent && request.agent !== 'zcode' ? request.agent : 'opencode']
    if (request.kind === 'list') {
      const limit = request.limit ?? Infinity
      const value = await listOpenCodeSqliteSessionsCached({
        agent: listAgent,
        dbPaths: request.dbPaths,
        limit,
        scopePaths: request.scopePaths,
        readDb: async (dbPath, issues) =>
          reader.list({ ...request, dbPaths: [dbPath], agent, limit, issues })
      })
      return { id: request.id, ok: true, value }
    }
    if (request.kind === 'capture') {
      const value = await reader.capture({ ...request, agent })
      return { id: request.id, ok: true, value }
    }
    if (request.kind !== 'parse') {
      throw new Error('Unsupported OpenCode SQLite request')
    }
    const parse = async () => reader.parse({ ...request, agent })
    const session = request.fullFirstUserPrompt
      ? await withFullFirstUserPromptCapture(parse)
      : await parse()
    return { id: request.id, ok: true, value: session }
  } catch (err) {
    return { id: request.id, ok: false, error: errorMessage(err) }
  }
}
