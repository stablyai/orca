import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathSegments } from './session-file-discovery'
import { resolveAbsoluteDirOverride } from '../../../shared/file-access/absolute-dir-override'
import type { AiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultFileDeletableAgent } from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { GROK_AGENT_SOURCE } from '../scanners/grok/session-scanner-grok-sources'
import {
  codexHomeForSessionsDir,
  uniqueCodexSessionsDirs
} from '../scanners/codex/session-scanner-codex-paths'
import { codexSessionRootRank } from '../scanners/codex/codex-session-root-dedup'
import { clineMessagesPathForMetadata } from '../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import { isClineSessionMetadataPath } from '../scanners/cline/session-scanner-cline-parser'
import { cursorChatMetaPath } from '../scanners/cursor/session-scanner-cursor-chat-meta'
import { DEFAULT_CURSOR_PROJECTS_DIR } from '../scanners/cursor/session-scanner-cursor-desktop-projects'
import { defaultDevinCliDirectory } from '../scanners/devin/session-scanner-devin-sources'
import { devinSessionsDbDependencyPath } from '../scanners/devin/session-scanner-devin-db'
import { droidSettingsPathForTranscript } from '../scanners/droid/session-scanner-droid-settings'
import { resolveKimiSessionsDir } from '../scanners/kimi/session-scanner-kimi-paths'
import { resolveMuseSessionsDir } from '../../../shared/agent-hook-listener/providers/muse/muse-session-log'
import { KIRO_AGENT_SOURCE } from '../scanners/kiro/session-scanner-kiro-sources'

import { OPENCLAW_AGENT_SOURCE } from '../scanners/openclaw/openclaw-session-layout'
import { DSH_AGENT_SOURCE } from '../scanners/dsh/session-scanner-dsh-source'
import { isOmpConversationDirectory } from '../scanners/omp/session-scanner-omp-subagent-transcripts'
import {
  claudeProjectsRootDirs,
  codexHomeSessionsDir,
  ompSessionsRootDirs,
  sessionRootDirs,
  wslHomeSessionDirs
} from './session-scanner-roots'
import { isClaudeProjectBucketDirectory } from '../scanners/claude/claude-project-dir-encoding'
import { SUBAGENT_DIR_NAME } from '../scanners/claude/session-scanner-subagent-transcripts'
import { isVibeUnifiedSessionPath } from '../../../shared/ai-vault/session-display/vibe-unified-session-path'
import type { AiVaultScanOptions, FileWithMtime } from '../session-scanner-types'
import { ANTIGRAVITY_SESSION_SOURCE } from '../scanners/antigravity/session-scanner-antigravity-sources'
import {
  normalizeAgentSessionsDir,
  primeAgentSessionsDirFromEnv
} from './agent-session-directories'

export const DEFAULT_CODEX_HOME_DIR = join(homedir(), '.codex')
const GEMINI_SESSIONS_DIR = join(homedir(), '.gemini', 'tmp')
const COPILOT_SESSIONS_DIR = join(
  resolveAbsoluteDirOverride(process.env.COPILOT_HOME, join(homedir(), '.copilot')),
  'session-state'
)
const CODEBUDDY_PROJECTS_DIR = join(homedir(), '.codebuddy', 'projects')
const ROVO_SESSIONS_DIR = join(homedir(), '.rovodev', 'sessions')
export function piSessionHistorySessionsDir(): string {
  return normalizeAgentSessionsDir(
    process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.pi', 'agent', 'sessions'),
    '.pi'
  )
}
const PRIME_AGENT_SESSIONS_DIR = primeAgentSessionsDirFromEnv()
const DROID_SESSIONS_DIR = join(homedir(), '.factory', 'sessions')
const DROID_PROJECTS_DIR = join(homedir(), '.factory', 'projects')
const CLINE_SESSIONS_DIR =
  process.env.CLINE_SESSION_DATA_DIR?.trim() || join(homedir(), '.cline', 'data', 'sessions')
// Vibe stores sessions in $VIBE_HOME/logs/session: session_<ts>_<id>/{messages.jsonl,meta.json} in older
// releases, unified/<id>/{meta.json,CURRENT,...} since.
const VIBE_SESSIONS_DIR = join(
  resolveAbsoluteDirOverride(process.env.VIBE_HOME, join(homedir(), '.vibe')),
  'logs',
  'session'
)

/** Shared discovery rules constrain which paths the delete validator accepts. */
export type AiVaultAgentSource = {
  // Resolve lazily: module-time Grok resolution breaks cross-chunk initialization ordering.
  rootDirs: (options: AiVaultScanOptions, wslHomeDirs: readonly string[]) => string[]
  extensions: readonly string[]
  filePredicate?: (filePath: string) => boolean
  selectFiles?: (files: readonly FileWithMtime[]) => FileWithMtime[]
  // Sidecar stats affect freshness and recency; async resolution supports non-derived paths.
  contentDependencyPath?: (filePath: string) => string | undefined | Promise<string | undefined>
  // Return false to skip a directory; depth 0 is a child of the root.
  directoryPredicate?: (name: string, depth: number) => boolean
  // Share the per-agent limit across alternate roots for one install.
  mergeRootDiscoveries?: boolean
  // Skip a root that resolves (symlink or junction) to an earlier one.
  dedupeRealRootDirs?: boolean
}

type AiVaultAgentSourceTable = Record<
  Exclude<AiVaultFileDeletableAgent, 'antigravity'>,
  AiVaultAgentSource
> &
  Partial<Record<AiVaultAgent, AiVaultAgentSource>>

// OpenCode and Antigravity use dedicated discovery for their storage layouts.
export const AI_VAULT_AGENT_SOURCES: AiVaultAgentSourceTable = {
  claude: {
    rootDirs: (options, wslHomeDirs) =>
      claudeProjectsRootDirs({
        claudeProjectsDir: options.claudeProjectsDir,
        wslHomeDirs,
        claudeProfileProjectsDirs: options.claudeProfileProjectsDirs
      }),
    extensions: ['.jsonl'],
    // Subagent transcripts are read under their parent instead of duplicating History rows.
    directoryPredicate: isClaudeProjectBucketDirectory,
    // Account homes link their projects folder to the user's shared one.
    dedupeRealRootDirs: true
  },
  qoder: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(
        options.qoderProjectsDir ?? join(homedir(), '.qoder', 'projects'),
        wslHomeDirs,
        ['.qoder', 'projects']
      ),
    extensions: ['.jsonl'],
    directoryPredicate: (name) => name !== SUBAGENT_DIR_NAME
  },
  codebuddy: {
    rootDirs: (options, wslHomeDirs) => [
      options.codebuddyProjectsDir ?? CODEBUDDY_PROJECTS_DIR,
      ...wslHomeDirs.map((homeDir) => join(homeDir, '.codebuddy', 'projects'))
    ],
    extensions: ['.jsonl'],
    // Nested subagent transcripts are not independent top-level conversations.
    directoryPredicate: (name) => name !== SUBAGENT_DIR_NAME
  },
  codex: {
    rootDirs: (options, wslHomeDirs) => {
      const defaultHome = options.defaultCodexHomeDir ?? DEFAULT_CODEX_HOME_DIR
      const rank = (dir: string) => codexSessionRootRank(codexHomeForSessionsDir(dir, defaultHome))
      // Linked roots keep their first spelling, so it must be the home listing prefers.
      return uniqueCodexSessionsDirs([
        options.codexSessionsDir ?? codexHomeSessionsDir(),
        ...wslHomeSessionDirs('codex', wslHomeDirs),
        ...(options.additionalCodexSessionsDirs ?? [])
      ]).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
    },
    // Codex archives rollouts idle 7+ days as .jsonl.zst (#40312); only rollout-named archives.
    extensions: ['.jsonl', '.zst'],
    filePredicate: (filePath) =>
      !filePath.toLowerCase().endsWith('.zst') ||
      /^rollout-.+\.jsonl\.zst$/.test(basename(filePath)),
    // Managed account homes link their sessions folder to the shared one.
    dedupeRealRootDirs: true
  },
  gemini: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(options.geminiSessionsDir ?? GEMINI_SESSIONS_DIR, wslHomeDirs, [
        '.gemini',
        'tmp'
      ]),
    extensions: ['.json', '.jsonl'],
    // Sessions live in each project's chats folder; its logs and checkpoints are not sessions.
    directoryPredicate: (name, depth) => depth === 0 || (depth === 1 && name === 'chats'),
    filePredicate: (filePath) => /[\\/]chats[\\/][^\\/]+$/.test(filePath)
  },
  copilot: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(options.copilotSessionsDir ?? COPILOT_SESSIONS_DIR, wslHomeDirs, [
        '.copilot',
        'session-state'
      ]),
    extensions: ['.jsonl']
  },
  cursor: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(options.cursorProjectsDir ?? DEFAULT_CURSOR_PROJECTS_DIR, wslHomeDirs, [
        '.cursor',
        'projects'
      ]),
    extensions: ['.jsonl'],
    filePredicate: (filePath) => pathSegments(filePath).includes('agent-transcripts'),
    contentDependencyPath: cursorChatMetaPath
  },
  grok: GROK_AGENT_SOURCE,
  devin: {
    rootDirs: (options, wslHomeDirs) => [
      ...(options.devinTranscriptsDir
        ? [options.devinTranscriptsDir]
        : [
            join(defaultDevinCliDirectory(), 'transcripts'),
            join(defaultDevinCliDirectory(), 'agent_logs')
          ]),
      ...[
        ...(options.devinAccountCliDirs ?? []),
        ...wslHomeDirs.map((home) => join(home, '.local', 'share', 'devin', 'cli'))
      ].flatMap((cliDir) => ['transcripts', 'agent_logs'].map((dir) => join(cliDir, dir)))
    ],
    mergeRootDiscoveries: true,
    extensions: ['.json'],
    // Database-only title or visibility changes must refresh sessions without rereading transcripts.
    contentDependencyPath: devinSessionsDbDependencyPath
  },
  jcode: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(
        options.jcodeSessionsDir ??
          join(process.env.JCODE_HOME?.trim() || join(homedir(), '.jcode'), 'sessions'),
        wslHomeDirs,
        ['.jcode', 'sessions']
      ),
    extensions: ['.json'],
    // Exclude live journals and consolidated backups.
    filePredicate: (filePath) => basename(filePath).startsWith('session_')
  },
  kiro: KIRO_AGENT_SOURCE,
  rovo: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(options.rovoSessionsDir ?? ROVO_SESSIONS_DIR, wslHomeDirs, [
        '.rovodev',
        'sessions'
      ]),
    extensions: ['.json'],
    filePredicate: (filePath) => basename(filePath) === 'metadata.json'
  },
  pi: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(options.piSessionsDir ?? piSessionHistorySessionsDir(), wslHomeDirs, [
        '.pi',
        'agent',
        'sessions'
      ]),
    extensions: ['.jsonl'],
    // OMP inherits PI_CODING_AGENT_DIR, so Pi's folder can hold OMP's task artifacts.
    directoryPredicate: isOmpConversationDirectory
  },
  omp: {
    rootDirs: (options, wslHomeDirs) =>
      ompSessionsRootDirs({ ompSessionsDir: options.ompSessionsDir, wslHomeDirs }),
    extensions: ['.jsonl'],
    directoryPredicate: isOmpConversationDirectory
  },
  'prime-agent': {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(options.primeAgentSessionsDir ?? PRIME_AGENT_SESSIONS_DIR, wslHomeDirs, [
        '.prime',
        'agent',
        'sessions'
      ]),
    extensions: ['.jsonl']
  },
  openclaw: OPENCLAW_AGENT_SOURCE,
  droid: {
    rootDirs: (options, wslHomeDirs) => [
      ...sessionRootDirs(options.droidSessionsDir ?? DROID_SESSIONS_DIR, wslHomeDirs, [
        '.factory',
        'sessions'
      ]),
      ...sessionRootDirs(options.droidProjectsDir ?? DROID_PROJECTS_DIR, wslHomeDirs, [
        '.factory',
        'projects'
      ])
    ],
    extensions: ['.jsonl'],
    // Settings-only model/token updates must refresh sessions without reparsing the transcript.
    contentDependencyPath: droidSettingsPathForTranscript
  },
  cline: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(options.clineSessionsDir ?? CLINE_SESSIONS_DIR, wslHomeDirs, [
        '.cline',
        'data',
        'sessions'
      ]),
    extensions: ['.json'],
    filePredicate: isClineSessionMetadataPath,
    contentDependencyPath: clineMessagesPathForMetadata,
    // Cline stores one manifest directly beneath each session directory.
    directoryPredicate: (_name, depth) => depth === 0
  },
  kimi: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(resolveKimiSessionsDir(options.kimiSessionsDir), wslHomeDirs, [
        '.kimi-code',
        'sessions'
      ]),
    extensions: ['.json'],
    // Match session state files rather than sibling agent wire transcripts.
    filePredicate: (filePath) =>
      basename(filePath) === 'state.json' && basename(dirname(filePath)).startsWith('session_')
  },
  muse: {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(resolveMuseSessionsDir(options.museSessionsDir), wslHomeDirs, [
        '.local',
        'share',
        'muse',
        'sessions'
      ]),
    extensions: ['.jsonl'],
    // Exclude log, SQLite and materialized-projection sidecars.
    filePredicate: (filePath) => basename(filePath) === 'session.jsonl'
  },
  'mistral-vibe': {
    rootDirs: (options, wslHomeDirs) =>
      sessionRootDirs(options.mistralVibeSessionsDir ?? VIBE_SESSIONS_DIR, wslHomeDirs, [
        '.vibe',
        'logs',
        'session'
      ]),
    extensions: ['.jsonl', '.json'],
    // Skip the active/ locks and plugins/ beside the sessions, and unified/'s subagent folders.
    directoryPredicate: (name, depth) =>
      depth === 0
        ? name.startsWith('session_') || name === 'unified'
        : depth === 1 && !name.startsWith('child-'),
    filePredicate: (filePath) =>
      isVibeUnifiedSessionPath(filePath) ||
      (basename(filePath) === 'messages.jsonl' &&
        basename(dirname(filePath)).startsWith('session_')),
    // An older session's meta.json carries its id, title and stats; CURRENT moves with each
    // generation a unified session saves.
    contentDependencyPath: (filePath) =>
      join(dirname(filePath), isVibeUnifiedSessionPath(filePath) ? 'CURRENT' : 'meta.json')
  },
  dsh: DSH_AGENT_SOURCE
}

export function sessionDeleteAgentSource(agent: AiVaultFileDeletableAgent): AiVaultAgentSource {
  return agent === 'antigravity' ? ANTIGRAVITY_SESSION_SOURCE : AI_VAULT_AGENT_SOURCES[agent]
}

// The Pi walk labels the OMP transcripts it reads, so an OMP row can sit under Pi's roots too.
export function sessionRowRootDirs(
  agent: AiVaultFileDeletableAgent,
  options: AiVaultScanOptions,
  wslHomeDirs: readonly string[]
): string[] {
  const roots = sessionDeleteAgentSource(agent).rootDirs(options, wslHomeDirs)
  return agent === 'omp'
    ? [...roots, ...AI_VAULT_AGENT_SOURCES.pi.rootDirs(options, wslHomeDirs)]
    : roots
}
