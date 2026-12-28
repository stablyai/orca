import { createHash } from 'node:crypto'
import type {
  ConversationReferenceRead,
  ConversationReferencePage,
  ConversationSource
} from '#shared/conversation-reference'
import { wslGatedStat } from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { parseAgentSessionFile } from './parsing/session-scanner-agent-parser'
import {
  splitOpenCodeSqliteCandidate,
  type SqliteSessionAgent
} from '#shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { isMissingTranscriptPathError } from './discovery/session-path-absence'
import {
  collectConversationReferencePage,
  conversationProject
} from './conversation-reference-page'
import { withOpenCodeSqliteScanScope } from './scanners/opencode/sqlite/session-scanner-opencode-sqlite-scan-scope'
import { withDevinSessionsDbScan } from './scanners/devin/session-scanner-devin-db'
import { withFullTranscriptText } from './transcripts/session-transcript-message-content'
import { mergeOpenCodeWslReaders } from './scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import { readReferencePageForHost } from './scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import type { OpenCodeWslRuntime } from './scanners/opencode/reader-transport/session-scanner-opencode-wsl-runtime'
import { toHostReadableTranscriptPath } from '../native-chat/transcript-discovery/host-readable-transcript-path'

export type ConversationTranscriptRead = {
  id: string
  source: Extract<ConversationSource, { kind: 'transcript' }>
  request: ConversationReferenceRead
  wslOpenCodeReaders?: readonly OpenCodeWslRuntime[]
}

function sqliteSessionAgent(
  agent: Extract<ConversationSource, { kind: 'transcript' }>['agent']
): SqliteSessionAgent | null {
  return agent === 'opencode' ||
    agent === 'opencode2' ||
    agent === 'zcode' ||
    agent === 'hermes' ||
    agent === 'devin'
    ? agent
    : null
}

async function statOptionalWal(path: string, signal?: AbortSignal): Promise<string> {
  try {
    const info = await wslGatedStat(path, 'exact', signal)
    // An empty 0-byte WAL holds no uncommitted frames and can appear or vanish on read-only opens.
    return info.size === 0 ? '' : `${info.size}:${info.mtimeMs}:${info.ino}`
  } catch (error) {
    if (isMissingTranscriptPathError(error)) {
      return ''
    }
    throw error
  }
}

async function statTranscriptRevision(
  path: string,
  includeSqliteWal: boolean,
  signal?: AbortSignal
): Promise<{ main: Awaited<ReturnType<typeof wslGatedStat>>; signature: string }> {
  const main = await wslGatedStat(path, 'exact', signal)
  const mainSig = `${main.size}:${main.mtimeMs}:${main.ino}`
  if (!includeSqliteWal) {
    return { main, signature: mainSig }
  }
  const walSig = await statOptionalWal(`${path}-wal`, signal)
  return { main, signature: `${mainSig}|${walSig}` }
}

export async function readConversationTranscript(
  input: ConversationTranscriptRead,
  signal?: AbortSignal
): Promise<Omit<ConversationReferencePage, 'reference'>> {
  const { source, request, id } = input
  if (input.wslOpenCodeReaders) {
    mergeOpenCodeWslReaders(input.wslOpenCodeReaders)
  }
  if (!source.filePath) {
    throw new Error('The reference has no saved source location. Attach it again.')
  }
  const sqliteAgent = sqliteSessionAgent(source.agent)
  const sqlite = sqliteAgent ? splitOpenCodeSqliteCandidate(source.filePath, sqliteAgent) : null
  const path = await toHostReadableTranscriptPath(sqlite?.dbPath ?? source.filePath, { signal })
  if (!path) {
    throw new Error('The source conversation file is unavailable.')
  }
  const isSqlite = Boolean(sqlite || (sqliteAgent !== null && /\.(db|sqlite)$/i.test(path)))
  const before = await statTranscriptRevision(path, isSqlite, signal)
  const version = createHash('sha256').update(before.signature).digest('hex')
  if (isSqlite && sqliteAgent) {
    const result = await withDevinSessionsDbScan(() =>
      withOpenCodeSqliteScanScope(() =>
        readReferencePageForHost({
          dbPath: path,
          sessionId: source.sessionId,
          platform: process.platform,
          ...(sqliteAgent === 'opencode' ? {} : { agent: sqliteAgent }),
          referenceId: id,
          version,
          request,
          signal
        })
      )
    )
    signal?.throwIfAborted()
    if (!result.session || result.session.sessionId !== source.sessionId) {
      throw new Error('The source file no longer matches the referenced conversation.')
    }
    const after = await statTranscriptRevision(path, isSqlite, signal)
    if (before.signature !== after.signature) {
      throw new Error('The conversation changed while reading it. Retry without --cursor.')
    }
    return { ...result.page, ...conversationProject(result.session.cwd) }
  }
  const page = collectConversationReferencePage(id, version, request)
  const session = await withFullTranscriptText(() =>
    parseAgentSessionFile(
      {
        agent: source.agent,
        codexHome: source.codexHome ?? null,
        file: {
          path,
          mtimeMs: before.main.mtimeMs,
          modifiedAt: before.main.mtime.toISOString(),
          sizeBytes: before.main.size
        }
      },
      process.platform,
      {
        active: true,
        push: page.push,
        reset: page.reset,
        // Forks can start with copied parent records. A full page alone cannot confirm the child.
        shouldStop: (sessionId) =>
          page.done() && (sessionId === undefined || sessionId === source.sessionId)
      },
      signal
    )
  )
  signal?.throwIfAborted()
  if (!session || session.sessionId !== source.sessionId) {
    throw new Error('The source file no longer matches the referenced conversation.')
  }
  const after = await statTranscriptRevision(path, isSqlite, signal)
  if (before.signature !== after.signature) {
    throw new Error('The conversation changed while reading it. Retry without --cursor.')
  }
  return { ...page.finish(), ...conversationProject(session.cwd) }
}
