import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { basename } from 'node:path'
import { aiVaultSessionLogFilePath } from '#shared/ai-vault/session-display/ai-vault-session-log-resource'
import type { ConversationReferenceRead, ConversationSource } from '#shared/conversation-reference'
import {
  wslGatedLstat,
  wslGatedStat
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { isMissingTranscriptPathError } from './discovery/session-path-absence'
import { listAntigravityChunkPaths } from './scanners/antigravity/antigravity-chunk-fs'
import { isAntigravityChunkTranscriptPath } from './scanners/antigravity/session-scanner-antigravity-paths'
import { parseAgentSessionFile } from './parsing/session-scanner-agent-parser'
import {
  splitOpenCodeSqliteCandidate,
  buildOpenCodeSqliteCandidatePath,
  type SqliteSessionAgent
} from '#shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { conversationProject } from './conversation-reference-page'
import {
  scopedConversationPage,
  type ReferenceScope,
  type SourceMessage,
  type SourcePage
} from './conversation-reference-scope'
import { withOpenCodeSqliteScanScope } from './scanners/opencode/sqlite/session-scanner-opencode-sqlite-scan-scope'
import { withDevinSessionsDbScan } from './scanners/devin/session-scanner-devin-db'
import { withFullTranscriptText } from './transcripts/session-transcript-message-content'
import { configureOpenCodeWslReaders } from './scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import type { OpenCodeWslRuntime } from './scanners/opencode/reader-transport/session-scanner-opencode-wsl-runtime'
import { toHostReadableTranscriptPath } from '../native-chat/transcript-discovery/host-readable-transcript-path'

export type ConversationTranscriptRead = {
  scope?: ReferenceScope
  id: string
  source: Extract<ConversationSource, { kind: 'transcript' }>
  request: ConversationReferenceRead
  wslOpenCodeReaders?: readonly OpenCodeWslRuntime[]
}

export function sqliteConversationCandidate(
  source: ConversationTranscriptRead['source']
): ReturnType<typeof splitOpenCodeSqliteCandidate> {
  const agent: SqliteSessionAgent | 'opencode' =
    source.agent === 'opencode' ||
    source.agent === 'opencode2' ||
    source.agent === 'zcode' ||
    source.agent === 'hermes' ||
    source.agent === 'devin'
      ? source.agent
      : 'opencode'
  return splitOpenCodeSqliteCandidate(source.filePath ?? '', agent)
}

function fileRevision(stat: Stats): string {
  return JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs])
}

async function transcriptRevision(
  agent: ConversationTranscriptRead['source']['agent'],
  path: string,
  signal?: AbortSignal
) {
  const main = await wslGatedStat(path, 'exact', signal)
  const signature = fileRevision(main)
  if (agent === 'antigravity' && isAntigravityChunkTranscriptPath(path)) {
    const hash = createHash('sha256').update(signature)
    const chunks = await listAntigravityChunkPaths(path, signal)
    if (!chunks) {
      throw new Error('The source conversation file is unavailable.')
    }
    for (const chunk of chunks) {
      const stat = await wslGatedLstat(chunk, 'exact', signal)
      if (!stat.isFile()) {
        throw new Error('The source conversation file is unavailable.')
      }
      hash.update(JSON.stringify(basename(chunk))).update(fileRevision(stat))
    }
    return { main, revision: hash.digest('hex'), split: true }
  }
  const log = aiVaultSessionLogFilePath({ agent, filePath: path })
  if (log && log !== path) {
    const hash = createHash('sha256').update(signature)
    try {
      hash.update(fileRevision(await wslGatedStat(log, 'exact', signal)))
    } catch (error) {
      // Metadata can exist before the first message file is created.
      if (!isMissingTranscriptPathError(error)) {
        throw error
      }
    }
    return { main, revision: hash.digest('hex'), split: true }
  }
  return { main, revision: signature, split: false }
}

export async function readConversationTranscript(
  input: ConversationTranscriptRead,
  signal?: AbortSignal
): Promise<SourcePage> {
  const { source, request, id } = input
  if (input.wslOpenCodeReaders) {
    configureOpenCodeWslReaders(input.wslOpenCodeReaders)
  }
  if (!source.filePath) {
    throw new Error('The reference has no saved source location. Attach it again.')
  }
  const sqlite = sqliteConversationCandidate(source)
  const path = await toHostReadableTranscriptPath(sqlite?.dbPath ?? source.filePath, { signal })
  if (!path) {
    throw new Error('The source conversation file is unavailable.')
  }
  const beforeRead = await transcriptRevision(source.agent, path, signal)
  const before = beforeRead.main
  const version = createHash('sha256')
    .update(
      JSON.stringify([
        source.kind,
        source.sessionId,
        source.agent,
        source.filePath,
        before.dev,
        before.ino,
        before.birthtimeMs
      ])
    )
    .digest('hex')
  const messages: SourceMessage[] = []
  let incomplete = false
  let skipped = false
  const candidatePath =
    sqlite ||
    ((source.agent === 'opencode' || source.agent === 'opencode2' || source.agent === 'zcode') &&
      /\.(db|sqlite)$/.test(path))
      ? buildOpenCodeSqliteCandidatePath(path, source.sessionId)
      : path
  const session = await withFullTranscriptText(() =>
    withDevinSessionsDbScan(() =>
      withOpenCodeSqliteScanScope(() =>
        parseAgentSessionFile(
          {
            agent: source.agent,
            codexHome: source.codexHome ?? null,
            file: {
              path: candidatePath,
              mtimeMs: before.mtimeMs,
              modifiedAt: before.mtime.toISOString(),
              sizeBytes: before.size
            }
          },
          process.platform,
          {
            active: true,
            push: (message) => {
              messages.push(message)
            },
            reset: () => {
              messages.length = 0
              incomplete = false
              skipped = false
            },
            markIncomplete: () => {
              incomplete = true
            }
          },
          signal,
          (records) => {
            skipped ||= records.length > 0
          }
        )
      )
    )
  )
  signal?.throwIfAborted()
  if (!session || session.sessionId !== source.sessionId) {
    throw new Error('The source file no longer matches the referenced conversation.')
  }
  const after = await transcriptRevision(source.agent, path, signal)
  signal?.throwIfAborted()
  if (incomplete || beforeRead.revision !== after.revision) {
    throw new Error('The conversation changed while reading it. Retry without --cursor.')
  }
  const page = scopedConversationPage(
    id,
    version,
    messages,
    request,
    input.scope ?? {},
    beforeRead.split ? beforeRead.revision : ''
  )
  if (skipped) {
    page.warnings.push(
      'Some source records were skipped because they exceeded the reader’s size limit.'
    )
  }
  return { ...page, ...conversationProject(session.cwd) }
}
