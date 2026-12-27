import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { isMuseSessionRelativePath } from '#shared/agent-hook-listener/providers/muse/muse-session-log'
import type { AiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  isAiVaultFileDeletableAgent,
  isAiVaultSyntheticSessionPath,
  type AiVaultFileDeletableAgent,
  type AiVaultSessionDeleteRejectionCode,
  type AiVaultSessionDeleteRemoval,
  type AiVaultSessionDeleteValidationResult,
  type AiVaultSessionDeleteWitness
} from '#shared/ai-vault/contracts/ai-vault-session-deletion'
import { isVibeUnifiedSessionPath } from '#shared/ai-vault/session-display/vibe-unified-session-path'
import { isGrokLegacySummaryPath } from '#shared/ai-vault/session-display/ai-vault-session-log-resource'
import { hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { antigravityChatBrainDir } from '../../antigravity/chat/antigravity-chat-home'
import {
  antigravitySessionSlotRoots,
  isAntigravityConversationOwnedByChat
} from '../../antigravity/sessions/antigravity-session-slot-lookup'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import {
  sessionDeleteAgentSource,
  sessionRowRootDirs
} from '../discovery/session-scanner-agent-sources'
import { isDiscoverableSessionFile } from '../discovery/session-file-discovery'
import {
  ANTIGRAVITY_CHUNK_KINDS,
  antigravityConversationDirFromTranscriptPath,
  antigravityConversationIdFromTranscriptPath,
  antigravitySiblingTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import { ANTIGRAVITY_SESSION_SLOT_SOURCE } from '../scanners/antigravity/session-scanner-antigravity-sources'
import { subagentTranscriptsDirFor } from '../scanners/claude/session-scanner-subagent-transcripts'
import { isInsideGrokAgentHostStore } from '../scanners/grok/session-scanner-grok-agent-host-paths'
import type { AiVaultScanOptions } from '../session-scanner-types'

// These sessions own their containing directory, including companion files.
const AI_VAULT_WHOLE_DIRECTORY_DELETE_AGENTS = new Set<AiVaultFileDeletableAgent>([
  'rovo',
  'grok',
  'cline',
  'mistral-vibe',
  'muse'
])

const ANTIGRAVITY_COMPANIONS: readonly [string, string][] = [
  ['conversations', '.db'],
  ['conversations', '.db-wal'],
  ['conversations', '.db-shm'],
  ['conversations', '.db-journal'],
  ['conversations', '.pb'],
  ['conversations', '.meta'],
  ['annotations', '.pbtxt'],
  ['presence', '.lock']
]

export type ValidateAiVaultSessionDeleteTargetArgs = {
  agent: AiVaultAgent
  sessionId?: string
  filePath: string
  executionHostId: ExecutionHostId | null | undefined
  // Supply WSL roots to keep validation synchronous.
  wslHomeDirs?: readonly string[]
  rootOptions?: AiVaultScanOptions
}

// Path approval still requires filesystem containment checks before removal.
export function validateAiVaultSessionDeleteTarget(
  args: ValidateAiVaultSessionDeleteTargetArgs
): AiVaultSessionDeleteValidationResult {
  const { agent } = args
  const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : ''
  if (!filePath) {
    return rejected(agent, 'invalid-path')
  }
  // Codex rollouts and OpenCode rows are removed by their own stores, never as a single file.
  if (!isAiVaultFileDeletableAgent(agent)) {
    return rejected(agent, 'unsupported-agent')
  }
  // Electron removal acts only on this host; remote paths require their own execution host.
  if (normalizeExecutionHostId(args.executionHostId) !== LOCAL_EXECUTION_HOST_ID) {
    return rejected(agent, 'non-local-host')
  }
  if (isAiVaultSyntheticSessionPath(filePath)) {
    return rejected(agent, 'synthetic-path')
  }

  // Collapse traversal before textual containment checks.
  const resolvedPath = resolve(filePath)
  const source = sessionDeleteAgentSource(agent)
  const rootOptions: AiVaultScanOptions =
    agent === 'antigravity'
      ? {
          includeAntigravityIdeSessions: true,
          ...(args.rootOptions === undefined && hasAppEnvironment()
            ? {
                antigravityChatBrainDir: antigravityChatBrainDir(getProfileUserDataPath()),
                antigravitySessionSlotsDirs: antigravitySessionSlotRoots(getProfileUserDataPath())
              }
            : {}),
          ...args.rootOptions
        }
      : agent === 'muse'
        ? {
            ...(args.rootOptions === undefined && hasAppEnvironment()
              ? { museAccountSessionsDirs: readManagedMuseSessionsDirs() }
              : {}),
            ...args.rootOptions
          }
        : (args.rootOptions ?? {})
  const roots = sessionRowRootDirs(agent, rootOptions, args.wslHomeDirs ?? [])
    // An empty root resolves to cwd and would silently allowlist it.
    .filter((rootDir) => rootDir.trim().length > 0)
    .map((rootDir) => resolve(rootDir))
  // Match companion roots to this transcript's host, including WSL distros.
  let matchedRoot = roots.find((root) => isPathInsideOrEqual(root, resolvedPath))
  let deleteSource = source
  if (!matchedRoot && agent === 'antigravity') {
    const slotRoot = (rootOptions.antigravitySessionSlotsDirs ?? [])
      .filter((r) => r.trim().length > 0)
      .map((r) => resolve(r))
      .find((r) => isPathInsideOrEqual(r, resolvedPath))
    if (slotRoot) {
      const slotConvId = antigravityConversationIdFromTranscriptPath(resolvedPath)
      if (slotConvId && isAntigravityConversationOwnedByChat(slotConvId)) {
        return rejected(agent, 'session-in-use')
      }
      matchedRoot = slotRoot
      deleteSource = ANTIGRAVITY_SESSION_SLOT_SOURCE
    }
  }
  if (!matchedRoot) {
    return rejected(agent, 'path-outside-known-roots')
  }
  // Deletion must accept only paths the scanner could discover.
  if (!isDiscoverableSessionFile(deleteSource, matchedRoot, resolvedPath)) {
    return rejected(agent, 'undiscoverable-path')
  }

  // Its subagents' transcripts live in sibling folders that only Vibe's own delete removes.
  if (agent === 'mistral-vibe' && isVibeUnifiedSessionPath(resolvedPath)) {
    return rejected(agent, 'undiscoverable-path')
  }

  if (agent === 'antigravity') {
    const convDir = antigravityConversationDirFromTranscriptPath(resolvedPath)
    const brainRoot =
      deleteSource === ANTIGRAVITY_SESSION_SLOT_SOURCE
        ? convDir
          ? dirname(convDir)
          : ''
        : matchedRoot
    const plan = brainRoot
      ? antigravityDeletePlan(resolvedPath, brainRoot, args.sessionId)
      : { allowed: false as const, reason: 'no-session-directory' as const }
    if (!plan.allowed) {
      return rejected(agent, plan.reason)
    }
    return {
      allowed: true,
      agent,
      resolvedPath,
      removals: plan.removals,
      witnesses: plan.witnesses
    }
  }

  const removals = sessionDeleteRemovals({ agent, resolvedPath, matchedRoot, roots })
  if (!removals) {
    return rejected(agent, 'no-session-directory')
  }

  return { allowed: true, agent, resolvedPath, removals }
}

// Remove companions before the transcript; preserve file-history rewind backups of the user's files.
function sessionDeleteRemovals(args: {
  agent: Exclude<AiVaultFileDeletableAgent, 'antigravity'>
  resolvedPath: string
  matchedRoot: string
  roots: readonly string[]
}): readonly AiVaultSessionDeleteRemoval[] | null {
  const { agent, resolvedPath, matchedRoot, roots } = args

  if (
    AI_VAULT_WHOLE_DIRECTORY_DELETE_AGENTS.has(agent) &&
    (agent !== 'grok' ||
      (isGrokLegacySummaryPath(resolvedPath) &&
        !isInsideGrokAgentHostStore(matchedRoot) &&
        !isInsideGrokAgentHostStore(resolvedPath)))
  ) {
    const sessionDir = dirname(resolvedPath)
    if (
      normalizeRuntimePathForComparison(sessionDir) ===
        normalizeRuntimePathForComparison(matchedRoot) ||
      !isPathInsideOrEqual(matchedRoot, sessionDir) ||
      // Guard Muse date shards so a misplaced file under YYYY/, MM/, or DD/ can never delete sibling sessions.
      (agent === 'muse' && !isMuseSessionRelativePath(relative(matchedRoot, resolvedPath)))
    ) {
      return null
    }
    return [{ path: sessionDir, kind: 'directory', roots: [matchedRoot] }]
  }

  if (agent === 'claude') {
    const sessionId = basename(resolvedPath, extname(resolvedPath))
    // Empty or dot stems would resolve to a project directory containing other sessions.
    if (!sessionId || sessionId === '.' || sessionId === '..') {
      return null
    }
    // Reuse the scanner's companion layout and remove the enclosing session directory too.
    const sessionDir = dirname(subagentTranscriptsDirFor(resolvedPath))
    // Use this distro's session-env, never the local host's.
    const sessionEnvRoot = join(dirname(matchedRoot), 'session-env')
    return [
      { path: sessionDir, kind: 'directory', roots },
      { path: join(sessionEnvRoot, sessionId), kind: 'directory', roots: [sessionEnvRoot] },
      { path: resolvedPath, kind: 'file', roots }
    ]
  }

  return [{ path: resolvedPath, kind: 'file', roots }]
}

// Delete per-conversation db/annotation/lock companions before brain/<id> so failures leave the row visible to retry.
function antigravityDeletePlan(
  resolvedPath: string,
  matchedRoot: string,
  sessionId: string | undefined
):
  | {
      allowed: true
      removals: readonly AiVaultSessionDeleteRemoval[]
      witnesses: readonly AiVaultSessionDeleteWitness[]
    }
  | { allowed: false; reason: AiVaultSessionDeleteRejectionCode } {
  const conversationId = antigravityConversationIdFromTranscriptPath(resolvedPath)
  if (
    !conversationId ||
    conversationId === '.' ||
    conversationId === '..' ||
    /[\\/\0]/.test(conversationId)
  ) {
    return { allowed: false, reason: 'no-session-directory' }
  }
  if (sessionId !== undefined) {
    const suppliedId = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!suppliedId || suppliedId !== conversationId) {
      return { allowed: false, reason: 'invalid-path' }
    }
  }
  const conversationDir = antigravityConversationDirFromTranscriptPath(resolvedPath)
  if (
    !conversationDir ||
    normalizeRuntimePathForComparison(dirname(conversationDir)) !==
      normalizeRuntimePathForComparison(matchedRoot) ||
    basename(conversationDir) !== conversationId
  ) {
    return { allowed: false, reason: 'no-session-directory' }
  }
  const agyHome = dirname(matchedRoot)
  const companions: AiVaultSessionDeleteRemoval[] =
    agyHome !== dirname(agyHome) && basename(matchedRoot).toLowerCase() === 'brain'
      ? ANTIGRAVITY_COMPANIONS.map(([dir, suffix]) => ({
          path: join(agyHome, dir, `${conversationId}${suffix}`),
          kind: 'file',
          roots: [agyHome]
        }))
      : []
  const logsDir = join(conversationDir, '.system_generated', 'logs')
  const sibling = antigravitySiblingTranscriptPath(resolvedPath)
  const fileWitnessPaths = [
    ...new Set([
      resolvedPath,
      ...(sibling ? [sibling] : []),
      join(logsDir, 'transcript_full.jsonl'),
      join(logsDir, 'transcript.jsonl')
    ])
  ]
  const witnesses: AiVaultSessionDeleteWitness[] = [
    ...fileWitnessPaths.map((path) => ({ path, kind: 'file' as const, roots: [conversationDir] })),
    ...ANTIGRAVITY_CHUNK_KINDS.map((chunkKind) => ({
      path: join(logsDir, 'chunks', chunkKind),
      kind: 'chunk-directory' as const,
      roots: [conversationDir]
    }))
  ]
  return {
    allowed: true,
    removals: [...companions, { path: conversationDir, kind: 'directory', roots: [matchedRoot] }],
    witnesses
  }
}

function rejected(
  agent: AiVaultAgent,
  reason: AiVaultSessionDeleteRejectionCode
): AiVaultSessionDeleteValidationResult {
  return { allowed: false, agent, reason }
}

function readManagedMuseSessionsDirs(): string[] {
  try {
    return getManagedDataAccountService()
      .transcriptEnvironments('muse')
      .map((env) => join(env.XDG_DATA_HOME, 'muse', 'sessions'))
  } catch {
    return []
  }
}
