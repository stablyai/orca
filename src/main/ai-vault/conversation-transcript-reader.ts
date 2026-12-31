import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { aiVaultSessionLogFilePath } from '#shared/ai-vault/session-display/ai-vault-session-log-resource'
import type {
  ConversationReferenceRead,
  ConversationReferencePage,
  ConversationSource
} from '#shared/conversation-reference'
import {
  wslGatedLstat,
  wslGatedStat
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { listAntigravityChunkPaths } from './scanners/antigravity/antigravity-chunk-fs'
import { isAntigravityChunkTranscriptPath } from './scanners/antigravity/session-scanner-antigravity-paths'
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

async function statOptionalFile(path: string, signal?: AbortSignal): Promise<string> {
  try {
    const info = await wslGatedStat(path, 'exact', signal)
    // Empty logs have no messages, and a zero-byte WAL can appear or vanish on read-only opens.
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
  agent: ConversationTranscriptRead['source']['agent'],
  includeSqliteWal: boolean,
  signal?: AbortSignal
) {
  const main = await wslGatedStat(path, 'exact', signal)
  const mainSig = `${main.size}:${main.mtimeMs}:${main.ino}`
  if (includeSqliteWal) {
    const walSig = await statOptionalFile(`${path}-wal`, signal)
    return { main, signature: `${mainSig}|${walSig}`, hashMessages: false }
  }
  if (agent === 'antigravity' && isAntigravityChunkTranscriptPath(path)) {
    const chunks = await listAntigravityChunkPaths(path, signal)
    if (!chunks) {
      throw new Error('The source conversation file is unavailable.')
    }
    const series = createHash('sha256').update(mainSig)
    for (const chunk of chunks) {
      const stat = await wslGatedLstat(chunk, 'exact', signal)
      if (!stat.isFile()) {
        throw new Error('The source conversation file is unavailable.')
      }
      series.update(JSON.stringify([basename(chunk), stat.size, stat.mtimeMs, stat.ino]))
    }
    return { main, signature: series.digest('hex'), hashMessages: true }
  }
  const log = aiVaultSessionLogFilePath({ agent, filePath: path })
  if (log && log !== path) {
    const logSig = await statOptionalFile(log, signal)
    return { main, signature: `${mainSig}|${logSig}`, hashMessages: true }
  }
  // Kimi selects a wire log from state, and legacy OpenCode assembles separate message and part files.
  return { main, signature: mainSig, hashMessages: agent === 'kimi' || agent === 'opencode' }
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
  const revision = () => statTranscriptRevision(path, source.agent, isSqlite, signal)
  const before = await revision()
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
    const after = await revision()
    if (before.signature !== after.signature) {
      throw new Error('The conversation changed while reading it. Retry without --cursor.')
    }
    return { ...result.page, ...conversationProject(result.session.cwd) }
  }
  const page = collectConversationReferencePage(id, version, request, {
    hashMessages: before.hashMessages
  })
  let skipped = false
  let incomplete = false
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
        markIncomplete: () => {
          incomplete = true
        },
        // Forks can start with copied parent records. A full page alone cannot confirm the child.
        shouldStop: (sessionId) =>
          page.done() && (sessionId === undefined || sessionId === source.sessionId)
      },
      signal,
      (records) => {
        skipped ||= records.length > 0
      }
    )
  )
  signal?.throwIfAborted()
  if (!session || session.sessionId !== source.sessionId) {
    throw new Error('The source file no longer matches the referenced conversation.')
  }
  const after = await revision()
  if (incomplete || before.signature !== after.signature) {
    throw new Error('The conversation changed while reading it. Retry without --cursor.')
  }
  const result = page.finish()
  if (skipped) {
    result.warnings.push(
      'Some source records were skipped because they exceeded the reader’s size limit.'
    )
  }
  return { ...result, ...conversationProject(session.cwd) }
}
