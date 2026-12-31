import { dirname } from 'node:path'
import {
  isBuiltInAiVaultAgent,
  type AiVaultAgent,
  type BuiltInAiVaultAgent
} from '#shared/ai-vault/contracts/ai-vault-types'
import { noteAiVaultScanContentRead } from '../scan-lifecycle/ai-vault-scan-progress'
import {
  openTranscriptReadStream,
  readTranscriptSlice,
  wslGatedReadFile
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  isZstdTranscriptPath,
  readZstdTranscriptSlice,
  zstdTranscriptStream
} from '../../native-chat/transcript-streaming/transcript-zstd-decompression'
import {
  CLAUDE_CWD_BUCKET_LAYOUT,
  CODEBUDDY_CWD_BUCKET_LAYOUT,
  PI_CWD_BUCKET_LAYOUT,
  type CwdBucketLayout
} from './session-cwd-bucket-layouts'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileCandidate
} from '../session-scanner-types'
import { asRecord } from '../parsing/session-record-fields'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../parsing/session-json-object'
import { clineManifestCwd } from '../scanners/cline/session-scanner-cline-parser'
import {
  cursorChatMetaUnavailable,
  readCursorChatMeta,
  readCursorDesktopProjectCwd
} from '../scanners/cursor/session-scanner-cursor-chat-meta'
import { readCursorAcpSessionMeta } from '../scanners/cursor/session-scanner-cursor-acp-meta'
import { isCursorAcpSessionStorePath } from '../../../shared/ai-vault/session-display/cursor-acp-session-path'
import { rovoSessionCwd } from '../scanners/session-scanner-rovo-metadata'
import { readGrokSessionScopeCwd } from '../scanners/grok/session-scanner-grok-agent-host-metadata'
import { listedKiroMetadata } from '../scanners/kiro/session-scanner-kiro-parser'
import { kiroV3ManifestCwd } from '../scanners/kiro/session-scanner-kiro-v3-parser'
import { openCodeSessionCwd } from '../scanners/opencode/session-scanner-opencode-parser'
import { geminiSessionContext } from '../scanners/gemini/session-scanner-gemini-parsers'

type HeadRecord = Record<string, unknown>

/** { cwd: null } settles absence; null means the read could not settle it. */
export type ScopeCwdRead = { cwd: string | null } | null

/** Scope selection uses cwd buckets, bounded reads, full parses, or no cwd, depending on the agent. */
export type SessionScopeCwdSource =
  | { kind: 'bucket'; layout: CwdBucketLayout }
  | {
      kind: 'read'
      readCwd: (candidate: SessionFileCandidate, signal?: AbortSignal) => Promise<ScopeCwdRead>
    }
  | { kind: 'parse' }
  | { kind: 'none' }

const PARSE: SessionScopeCwdSource = { kind: 'parse' }

/** Opening-record cwd is provisional; a cached full parse takes precedence. */
function head(
  cwdOf: (record: HeadRecord) => unknown,
  firstReadBytes?: number
): SessionScopeCwdSource {
  return {
    kind: 'read',
    readCwd: async ({ file }, signal) => {
      const cwd = await readTranscriptHeadCwd(file, { cwdOf, firstReadBytes }, signal)
      return cwd === null ? null : { cwd }
    }
  }
}

function document(cwdOf: (content: string) => string | null): SessionScopeCwdSource {
  return { kind: 'read', readCwd: ({ file }, signal) => readDocumentCwd(file, cwdOf, signal) }
}

async function readDocumentCwd(
  file: FileWithMtime,
  cwdOf: (content: string) => string | null,
  signal?: AbortSignal
): Promise<ScopeCwdRead> {
  const content = await settledRead(
    () => wslGatedReadFile(file.path, 'utf-8', 'scan', signal),
    signal
  )
  if (content === null) {
    return null
  }
  noteAiVaultScanContentRead(signal, Buffer.byteLength(content))
  try {
    return { cwd: cwdOf(content) }
  } catch {
    return null
  }
}

function jsonRecord(content: string): Record<string, unknown> | null {
  return asRecord(JSON.parse(content) as unknown)
}

const SESSION_HEADER = head((record) => (record.type === 'session' ? record.cwd : undefined))

export async function matchesScopeCwd(
  candidate: SessionFileCandidate,
  cwd: string | null,
  inScope: (cwd: string | null, filePath: string) => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  const filePath = candidate.file.path
  return inScope(
    cwd ??
      (candidate.agent === 'cursor' ? await readCursorDesktopProjectCwd(filePath, signal) : null),
    filePath
  )
}

const CURSOR: SessionScopeCwdSource = {
  kind: 'read',
  readCwd: async ({ file }, signal) => {
    if (isCursorAcpSessionStorePath(file.path)) {
      const acp = await settledRead(() => readCursorAcpSessionMeta(file.path, signal), signal)
      return acp && { cwd: acp.cwd }
    }
    const meta = await settledRead(() => readCursorChatMeta(file.path, signal), signal)
    if (meta) {
      return { cwd: meta.cwd }
    }
    return file.sidecar === 'none' && !cursorChatMetaUnavailable(file.path) ? { cwd: null } : null
  }
}

/** JSONL sessions name their folder in Gemini's opening context; legacy documents record none. */
const GEMINI: SessionScopeCwdSource = {
  kind: 'read',
  readCwd: async ({ file }, signal) => {
    if (!file.path.endsWith('.jsonl')) {
      return { cwd: null }
    }
    const cwdOf = (record: HeadRecord): unknown => geminiSessionContext(record)?.cwd
    const cwd = await readTranscriptHeadCwd(file, { cwdOf }, signal)
    return cwd === null ? null : { cwd }
  }
}

export const AI_VAULT_SCOPE_CWD_SOURCES: Record<BuiltInAiVaultAgent, SessionScopeCwdSource> = {
  claude: { kind: 'bucket', layout: CLAUDE_CWD_BUCKET_LAYOUT },
  pi: { kind: 'bucket', layout: PI_CWD_BUCKET_LAYOUT },
  codebuddy: { kind: 'bucket', layout: CODEBUDDY_CWD_BUCKET_LAYOUT },
  // Codex base instructions can enlarge the first record beyond the default read chunk.
  codex: head(
    (record) => (record.type === 'session_meta' ? asRecord(record.payload)?.cwd : undefined),
    64 * 1024
  ),
  qoder: head((record) => record.cwd),
  omp: SESSION_HEADER,
  'prime-agent': SESSION_HEADER,
  openclaw: SESSION_HEADER,
  dsh: SESSION_HEADER,
  droid: head((record) => (record.type === 'session_start' ? record.cwd : undefined)),
  gemini: GEMINI,
  grok: {
    kind: 'read',
    readCwd: ({ file }, signal) =>
      settledRead(() => readGrokSessionScopeCwd(file.path, signal, file.sidecar), signal)
  },
  rovo: document((content) => {
    const metadata = jsonRecord(content)
    return metadata ? rovoSessionCwd(metadata) : null
  }),
  cline: document(clineManifestCwd),
  // V2 records `cwd`; V3 manifests record `workspacePaths`.
  kiro: document((content) => {
    const metadata = listedKiroMetadata(content)
    return metadata ? (extractString(metadata.cwd) ?? kiroV3ManifestCwd(metadata)) : null
  }),
  cursor: CURSOR,
  // Legacy session files; database rows (`<db>#<id>`) are already filtered by directory in SQL.
  opencode: {
    kind: 'read',
    readCwd: async ({ file }, signal) =>
      file.path.includes('#')
        ? null
        : readDocumentCwd(
            file,
            (content) => {
              const record = jsonRecord(content)
              return record ? openCodeSessionCwd(record) : null
            },
            signal
          )
  },
  // A cwd recorded mid-file, a sidecar join, a shared index, or a database row.
  hermes: PARSE,
  antigravity: PARSE,
  copilot: PARSE,
  opencode2: PARSE,
  zcode: PARSE,
  devin: PARSE,
  kimi: PARSE,
  muse: PARSE,
  jcode: PARSE,
  'mistral-vibe': {
    kind: 'read',
    readCwd: async ({ file }, signal) => {
      const { isVibeLegacyMetaPath, readVibeLegacyMeta } =
        await import('../../native-chat/transcript-history/mistral-vibe/vibe-legacy-session')
      if (isVibeLegacyMetaPath(file.path)) {
        const meta = await settledRead(() => readVibeLegacyMeta(dirname(file.path), signal), signal)
        return meta?.cwd ? { cwd: meta.cwd } : null
      }
      const { readVibeStoredIdentity } =
        await import('../../native-chat/transcript-history/mistral-vibe/vibe-stored-projection')
      const identity = await settledRead(() => readVibeStoredIdentity(file.path, signal), signal)
      return identity?.cwd ? { cwd: identity.cwd } : null
    }
  }
}

/** Answer from scope sources alone, without the global recency pass (Workspace and Project). */
export function scopeOnlyScan(
  options: Pick<AiVaultScanOptions, 'scopePaths' | 'scopeOnly'>
): boolean {
  return options.scopeOnly === true && (options.scopePaths?.length ?? 0) > 0
}

export function scopeCwdSource(agent: AiVaultAgent): SessionScopeCwdSource | undefined {
  return isBuiltInAiVaultAgent(agent) ? AI_VAULT_SCOPE_CWD_SOURCES[agent] : undefined
}

export function scopeWalksAgentFiles(
  agent: AiVaultAgent,
  scopePaths: readonly string[] | undefined
): boolean {
  const kind = scopeCwdSource(agent)?.kind
  return (scopePaths?.length ?? 0) > 0 && (kind === 'read' || kind === 'parse')
}

const HEAD_READ_BYTES = 8 * 1024
const HEAD_WIDENED_READ_BYTES = 64 * 1024

/** Null means unknown, requiring a full parse; it never proves the transcript is out of scope. */
export async function readTranscriptHeadCwd(
  file: FileWithMtime,
  source: { cwdOf: (record: HeadRecord) => unknown; firstReadBytes?: number },
  signal?: AbortSignal
): Promise<string | null> {
  const { cwdOf } = source
  let cwd: string | null = null
  const first = source.firstReadBytes ?? HEAD_READ_BYTES
  for (const length of first < HEAD_WIDENED_READ_BYTES
    ? [first, HEAD_WIDENED_READ_BYTES]
    : [first]) {
    let head: Buffer
    try {
      head = isZstdTranscriptPath(file.path)
        ? await readZstdTranscriptSlice(
            zstdTranscriptStream(openTranscriptReadStream(file.path, {}, 'scan', signal)),
            length
          )
        : await readTranscriptSlice(file.path, 0, length, 'scan', signal)
    } catch (error) {
      if (signal?.aborted) {
        throw error
      }
      return null
    }
    noteAiVaultScanContentRead(signal, head.length)
    const lines = head.toString('utf8').split(/\r?\n/)
    // A slice shorter than asked ended at EOF, so its last line is complete too.
    const complete = head.length < length ? lines : lines.slice(0, -1)
    cwd = firstHeadCwd(complete, cwdOf)
    if (cwd !== null || head.length < length) {
      break
    }
  }
  return cwd
}

function firstHeadCwd(
  lines: readonly string[],
  cwdOf: (record: HeadRecord) => unknown
): string | null {
  for (const line of lines) {
    const record = parseJsonObject(line)
    const cwd = record ? extractString(cwdOf(record)) : null
    if (cwd) {
      return cwd
    }
  }
  return null
}

async function settledRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return null
  }
}
