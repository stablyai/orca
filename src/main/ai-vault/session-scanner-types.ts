import type { Dirent } from 'node:fs'
import type {
  AiVaultAgent,
  AiVaultScanIssue,
  AiVaultSession,
  AiVaultSessionPreviewMessage
} from '../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type {
  TranscriptMessageSink,
  TranscriptSessionIdentity
} from './transcripts/session-transcript-consumers'
import type { SessionSidecarObservation } from './parse-cache/session-sidecar-stat'
import type { OpenCodeWslRuntime } from './scanners/opencode/reader-transport/session-scanner-opencode-wsl-runtime'
import type { SessionDiscoveryStatCache } from './discovery/session-discovery-stat-cache'

export type AiVaultScanOptions = {
  claudeProjectsDir?: string
  /** Account `projects` folders the System default does not link; resolved by the host process. */
  claudeProfileProjectsDirs?: readonly string[]
  codebuddyProjectsDir?: string
  qoderProjectsDir?: string
  codexSessionsDir?: string
  additionalCodexSessionsDirs?: readonly string[]
  // Override the default Codex home to test unprefixed resume commands without reading user data.
  defaultCodexHomeDir?: string
  wslHomeDirs?: readonly string[]
  wslOpenCodeReaders?: readonly OpenCodeWslRuntime[]
  geminiSessionsDir?: string
  antigravityBrainDir?: string
  antigravityAppHome?: string
  /** Orca's managed Antigravity chat transcripts; resolved by the host process. */
  antigravityChatBrainDir?: string
  /** Per-chat Antigravity session slot parents (`agy-sessions`, plus cross-drive fallback). */
  antigravitySessionSlotsDirs?: readonly string[]
  includeAntigravityIdeSessions?: boolean
  /** Keep sessions archived in Claude, which a list otherwise leaves out. */
  includeArchived?: boolean
  /** Also read chats archived in Codex, which search finds and a list leaves out. */
  includeArchivedCodex?: boolean
  copilotSessionsDir?: string
  cursorProjectsDir?: string
  /** Cursor Desktop's workspaceStorage; defaults to the platform location on macOS, Windows, and Linux. */
  cursorWorkspaceStorageDir?: string
  /** Native Chat's Cursor sessions and the config folders they run in; resolved by the host process. */
  cursorAcpSessions?: {
    folders: readonly { configDir: string; sessionIds: readonly string[] }[]
    /** Looked for under each WSL home's default `.cursor`. */
    wslSessionIds: readonly string[]
  }
  opencodeStorageDir?: string
  opencodeDbPaths?: readonly string[]
  /** Managed account OpenCode data directories; resolved by the host process. */
  opencodeAccountDataDirs?: readonly string[]
  zcodeDbPath?: string
  grokSessionsDir?: string
  devinTranscriptsDir?: string
  devinAccountCliDirs?: readonly string[]
  /** Hermes home whose state.db and profiles/<name>/state.db are scanned. */
  hermesHome?: string
  rovoSessionsDir?: string
  openclawStateDir?: string
  openclawLegacyStateDir?: string
  piSessionsDir?: string
  ompSessionsDir?: string
  primeAgentSessionsDir?: string
  droidSessionsDir?: string
  droidProjectsDir?: string
  clineSessionsDir?: string
  kimiSessionsDir?: string
  museSessionsDir?: string
  museAccountSessionsDirs?: readonly string[]
  jcodeSessionsDir?: string
  kiroSessionsDir?: string
  kiroV3SessionsDir?: string
  dshSessionsDir?: string
  /** Orca's chat journal database (`agent-session-domain.db`) for embedded sessions lacking native files. */
  orcaJournalDbPath?: string
  /** Folder workspace id -> directory path for journal records without a pinned launchDirectory. */
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  /** Task folder workspace id -> taskFolderRoot for journal records without a pinned launchDirectory. */
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
  limit?: number
  unlimited?: boolean
  limitPerAgent?: number
  // Include sessions for these workspace paths beyond the recency cap (AI_VAULT_SCOPE_CWD_SOURCES).
  scopePaths?: readonly string[]
  // Return only scopePaths sessions, skipping the global recency pass (Workspace and Project).
  scopeOnly?: boolean
  scopeWorkspaceId?: string
  scopeWorkspacePriorIds?: readonly string[]
  scopeWorkspaceSharesPath?: boolean
  /** Pre-resolved `"agent\0sessionId"` keys owned by `scopeWorkspaceId` for worker-side pre-filtering on shared paths. */
  scopeOwnedSessionKeys?: readonly string[]
  /** Pre-resolved `"agent\0sessionId"` keys placed into `scopeWorkspaceId` from another workspace (e.g. group-room members). */
  scopePlacedSessionKeys?: readonly string[]
  /** Directories of placed sessions so bucket and header pre-filters still visit them. */
  scopePlacedPaths?: readonly string[]
  platform?: NodeJS.Platform
  executionHostId?: ExecutionHostId
  /** Search indexing reuses stats of quiet files between complete sweeps. */
  statCache?: SessionDiscoveryStatCache
  /** Receives admitted sessions as they are parsed so callers can show results progressively. */
  onSessionFound?: (session: AiVaultSession) => void
  signal?: AbortSignal
}

export type FileWithMtime = {
  /** Antigravity alias observation, separate from the actual file stat/cache key. */
  aliasMtimeMs?: number
  path: string
  mtimeMs: number
  modifiedAt: string
  // Discovery’s transcript byte length avoids restats; synthetic database rows omit it.
  sizeBytes?: number
  // Synthetic change stamp for database-backed rows whose mutations can preserve mtimeMs.
  revision?: number
  sidecar?: SessionSidecarObservation
  // Codex dual-root scans use filesystem identity to deduplicate hardlink aliases.
  dev?: number
  ino?: number
  nlink?: number
}

/** Takes files past a scan's `limit` instead of keeping them; `settle` applies its backpressure. */
export type UnlimitedOverflowSink = {
  add(file: FileWithMtime): void
  settle(): Promise<void>
}

/** Numeric change stamp persisted in cache and search index `size_bytes` columns. */
export function fileVersionStamp(
  file: Pick<FileWithMtime, 'sizeBytes' | 'revision'>
): number | undefined {
  return file.sizeBytes ?? file.revision
}

export type SessionFileCandidate = {
  agent: AiVaultAgent
  file: FileWithMtime
  codexHome: string | null
  limitToStatSize?: boolean
  antigravityHistoryPath?: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
}

// Pass-local wrapper; only its original physical candidates may reach parsers or IPC.
export type SessionFileChoice = SessionFileCandidate & {
  alternatives?: readonly SessionFileCandidate[]
  /** Proven duplicates parsers never read; search retires their rows. */
  outrankedCopies?: readonly SessionFileCandidate[]
}

export function physicalSessionCandidates(
  choice: SessionFileChoice
): readonly SessionFileCandidate[] {
  return choice.alternatives ?? [choice]
}

export type SessionFileDiscovery = {
  agent: AiVaultAgent
  rootDir: string
  /** Synthetic candidates read from Orca's own chat journal database. */
  orcaJournal?: boolean
  files: FileWithMtime[]
  sqliteContainer?: { path: string; fullyEnumerated: boolean }
  // Discovered beyond `files`, kept only for a scoped scan's in-scope walk.
  scopeFiles?: FileWithMtime[]
  // Conversation folder -> one top-level artifact file, seen while walking Antigravity brains.
  antigravityArtifactPaths?: ReadonlyMap<string, string>
  // Names listed directly under an Antigravity brain root, one per conversation the root holds.
  antigravityConversationIds?: ReadonlySet<string>
  // Isolated slot history path -> (conversationId -> journal cwd) for active journal-backed slots.
  antigravitySlotJournalCwds?: ReadonlyMap<string, ReadonlyMap<string, string>>
  // Claude sessions archived in every walked root; absent when the walk did not look.
  archivedSessionIds?: ReadonlySet<string>
  // Declared roots not walked because they resolve to rootDir; rows under them are stale.
  aliasRootDirs?: readonly string[]
}

export type SessionParseResult = {
  sourceFailed?: boolean
  session: AiVaultSession | null
  issue: AiVaultScanIssue | null
}

export type ResumableParseFinalizeOptions = {
  signal?: AbortSignal
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
}

// clone() must isolate mutable fold state so failed or display-only reads cannot corrupt the cache.
export type ResumableSessionParseState = {
  consumeLine(line: string): void
  // Reject irrelevant records by bounded byte prefix before decoding large JSONL lines.
  consumeLineBytes?(line: Buffer): void
  shouldStop?(): boolean
  // Expose identity to consumers that commit before the transcript read ends.
  identity?(): TranscriptSessionIdentity | null
  clone(): ResumableSessionParseState
  touchFile(file: FileWithMtime): void
  // JSON fold state a restarted scanner can resume from; absent where state is not plain data.
  snapshot?(): unknown
  finalize(
    platform: NodeJS.Platform,
    options?: ResumableParseFinalizeOptions
  ): Promise<AiVaultSession | null> | AiVaultSession | null
}

export type SessionAccumulator = {
  agent: AiVaultAgent
  // Clones share the sink so one transcript read produces one message stream.
  messages: TranscriptMessageSink
  sessionId: string
  title: string | null
  fallbackTitle: string | null
  cwd: string | null
  branch: string | null
  model: string | null
  filePath: string
  createdAt: string | null
  updatedAt: string | null
  modifiedAt: string
  messageCount: number
  totalTokens: number
  previewMessages: AiVaultSessionPreviewMessage[]
  // The earliest retained preview is no longer the opening turn.
  previewMessagesTruncated: boolean
  antigravityOpeningPrompt?: AiVaultSession['antigravityOpeningPrompt'] | null
  // Opened on a subagent dispatch and has no user turn yet; such a transcript yields no session.
  antigravitySubagent?: boolean
  // Tokens of the last Copilot shutdown that wrote accountingSnapshot; the next such one repeats them.
  copilotCumulativeShutdownTokens?: number
  sessionOrigin?: 'main' | AiVaultSession['subagentSource']
  firstUserPrompt: string | null
  lastUserPrompt: string | null
  // Recoverable signal for a zero-turn transcript (see AiVaultSession).
  queuedMessageCount: number
  subagentTranscriptCount: number
  earliestTimestampMs: number
  latestTimestampMs: number
}

export type CodexUsageSnapshot = {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export type SessionFileWalkOptions = {
  extensions: Set<string>
  filePredicate?: (path: string) => boolean
  // Return false to prune a subtree; depth 0 denotes a child of rootDir.
  directoryPredicate?: (name: string, depth: number) => boolean
  strictErrors?: boolean
  readDirectory?: (dirPath: string) => Promise<Dirent[]>
  signal?: AbortSignal
}
