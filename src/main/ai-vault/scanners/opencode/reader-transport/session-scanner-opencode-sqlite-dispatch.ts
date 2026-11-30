import { readOpenCode2ForkCoverage } from '../../../../native-chat/transcript-history/opencode/transcript-opencode2-fork-coverage'
import { readOpenCodeDatabase } from '../sqlite/session-scanner-opencode-sqlite-open'
import {
  readOpenCodeTranscriptPage,
  readOpenCodeTranscriptSignal
} from '../../../../native-chat/transcript-history/opencode/transcript-opencode-sqlite-query'
import type { AiVaultScanIssue } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { OpenCodeNativeChatReadRequest } from './session-scanner-opencode-sqlite-worker-protocol'
import { captureOpenCodeSqliteSession } from '../sqlite/session-scanner-opencode-sqlite-capture'
import { listOpenCodeSqliteSessions } from '../sqlite/session-scanner-opencode-sqlite-list'
import { parseOpenCodeSqliteSession } from '../sqlite/session-scanner-opencode-sqlite'
import { listOpenCode2SqliteSessions } from '../../opencode2/session-scanner-opencode2-sqlite-list'
import {
  captureOpenCode2SqliteSession,
  parseOpenCode2SqliteSession
} from '../../opencode2/session-scanner-opencode2-sqlite'
import {
  hasHermesSession,
  readHermesChatTranscript
} from '../../../../native-chat/transcript-history/hermes/transcript-hermes-sqlite'
import {
  captureHermesSqliteSession,
  listHermesSqliteSessions,
  parseHermesSqliteSession
} from '../../hermes/session-scanner-hermes-sqlite'
import type {
  OpenCodeSqliteWorkerRequest,
  OpenCodeSqliteWorkerResponse
} from './session-scanner-opencode-sqlite-worker-protocol'

import { withFullFirstUserPromptCapture } from '../../../prompts/session-scanner-first-user-prompt-capture'

export async function handleOpenCodeSqliteRequest(
  request: OpenCodeSqliteWorkerRequest
): Promise<OpenCodeSqliteWorkerResponse> {
  try {
    if (request.kind === 'fork-coverage') {
      const value = readOpenCodeDatabase({
        dbPath: request.dbPath,
        read: (db) => readOpenCode2ForkCoverage(db, request.sessionId, request.sourceSessionId)
      })
      return { id: request.id, ok: true, value }
    }
    if (request.kind === 'hermes-history') {
      return { id: request.id, ok: true, value: readHermesChatTranscript(request) }
    }
    if (request.kind === 'hermes-exists') {
      return { id: request.id, ok: true, value: { exists: hasHermesSession(request) } }
    }
    if (request.kind === 'native-page' || request.kind === 'native-signal') {
      const value =
        request.kind === 'native-signal'
          ? readOpenCodeTranscriptSignal(request.dbPath, request.sessionId, request.agent)
          : await readOpenCodeNativeChatPage(request)
      return { id: request.id, ok: true, value }
    }
    if (request.kind === 'list') {
      const issues: AiVaultScanIssue[] = []
      const candidates =
        request.agent === 'hermes'
          ? listHermesSqliteSessions({
              dbPaths: request.dbPaths,
              limit: request.limit ?? Infinity,
              issues,
              scopePaths: request.scopePaths
            })
          : request.agent === 'opencode2'
            ? await listOpenCode2SqliteSessions({
                dbPaths: request.dbPaths,
                limit: request.limit ?? Infinity,
                issues,
                scopePaths: request.scopePaths
              })
            : await listOpenCodeSqliteSessions({
                dbPaths: request.dbPaths,
                limit: request.limit ?? Infinity,
                issues,
                agent: request.agent === 'zcode' ? 'zcode' : 'opencode',
                scopePaths: request.scopePaths
              })
      return { id: request.id, ok: true, value: { candidates, issues } }
    }
    if (request.kind === 'capture') {
      const capture =
        request.agent === 'hermes'
          ? captureHermesSqliteSession(request)
          : request.agent === 'opencode2'
            ? await captureOpenCode2SqliteSession(request)
            : await captureOpenCodeSqliteSession({
                ...request,
                agent: request.agent === 'zcode' ? 'zcode' : 'opencode'
              })
      return { id: request.id, ok: true, value: capture }
    }
    if (request.kind !== 'parse') {
      throw new Error('Unsupported OpenCode SQLite request')
    }
    const parse = async () =>
      request.agent === 'hermes'
        ? parseHermesSqliteSession(request)
        : request.agent === 'opencode2'
          ? await parseOpenCode2SqliteSession({
              dbPath: request.dbPath,
              sessionId: request.sessionId,
              platform: request.platform
            })
          : await parseOpenCodeSqliteSession({
              dbPath: request.dbPath,
              sessionId: request.sessionId,
              platform: request.platform,
              agent: request.agent === 'zcode' ? 'zcode' : 'opencode'
            })
    const session = request.fullFirstUserPrompt
      ? await withFullFirstUserPromptCapture(parse)
      : await parse()
    return { id: request.id, ok: true, value: session }
  } catch (err) {
    return { id: request.id, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function readOpenCodeNativeChatPage(request: OpenCodeNativeChatReadRequest) {
  const page = readOpenCodeTranscriptPage({
    ...request,
    limit: request.limit ?? 50,
    findPaging: request.findPaging === true || request.find !== undefined
  })
  const find = request.find
  if (!page || !find) {
    return page
  }
  const { countNativeChatFindText, foldNativeChatFindQuery } =
    await import('../../../../../shared/native-chat/find/native-chat-find-text')
  const query = foldNativeChatFindQuery(find.query)
  const documents = page.items.flatMap(({ message, rowid }) => {
    const count = countNativeChatFindText(message, query)
    if (count === null) {
      return []
    }
    const entryId = message.id
    return count > 0 ||
      entryId === find.start?.entryId ||
      entryId === find.messageAnchor ||
      rowid === find.messageAnchor
      ? [{ entryId, recordOffset: rowid, count }]
      : []
  })
  return { documents, hasMore: page.hasMore, beforeMessageRowId: page.beforeMessageRowId }
}
