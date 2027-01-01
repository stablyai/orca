import { join } from 'node:path'
import {
  getRepoExecutionHostId,
  isRemoteExecutionHostId,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  createRepoRowExecutionHostLookup,
  resolveWorktreeExecutionHost
} from '#shared/execution-host/worktree-execution-host-resolution'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type { Repo } from '#shared/repository/repo-types'
import type {
  DictationVocabularySnapshot,
  DictationWorkspaceSymbolsResult
} from '#shared/speech/dictation/dictation-vocabulary-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { collectAgentConversationTexts } from '../../speech/dictation-conversation-context'
import type { RemoteWorkspaceVocabularyDeps } from '../../speech/remote-workspace-dictation-vocabulary'
import { resolveExternalDictationVocabulary } from '../../speech/workspace-dictation-vocabulary-service'
import {
  scanWorkspaceSymbolsWithStatus,
  type OpenWorkspaceFileInput
} from '../../speech/workspace-symbol-scanner'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import { RUNTIME_REMOTE_WORKSPACE_VOCABULARY_DEPS } from './runtime-remote-vocabulary-deps'

const MAX_OWNER_OPEN_FILES = 20

type DictationVocabularyControllerDeps = {
  getStore: () => RuntimeStore | null
  resolveWorkspaceSelector: (
    selector: string,
    options?: { matchFolders?: boolean }
  ) => Promise<ResolvedWorktree>
  resolveWorkspacePath: (worktreeId: string) => Promise<string | null>
  getWorkspaceSessionForWorktree: (worktreeId: string) => WorkspaceSessionState | null
  readConversationTexts?: (worktreeId: string) => readonly string[]
  remoteDeps?: RemoteWorkspaceVocabularyDeps
}

function isRemoteOwnedWorktree(store: RuntimeStore, resolved: ResolvedWorktree): boolean {
  // Honor explicit worktree host before store.getRepo(repoId), which returns only the first row
  // when one repoId has both local and remote registrations.
  const explicitHostId = normalizeExecutionHostId(resolved.hostId)
  if (explicitHostId) {
    return isRemoteExecutionHostId(explicitHostId)
  }
  const scope = parseWorkspaceKey(resolved.id)
  if (scope?.type === 'folder') {
    const folder = store.getFolderWorkspace?.(scope.folderWorkspaceId)
    return folder ? isRemoteExecutionHostId(getRepoExecutionHostId(folder)) : false
  }
  const resolution = resolveWorktreeExecutionHost(
    createRepoRowExecutionHostLookup(store.getRepos()),
    { repoId: resolved.repoId, hostId: resolved.hostId }
  )
  if (resolution.kind === 'resolved') {
    return isRemoteExecutionHostId(resolution.hostId)
  }
  if (resolution.reason === 'ambiguous' || resolution.reason === 'malformed') {
    return true
  }
  const repo = store.getRepo(resolved.repoId)
  return repo ? isRemoteExecutionHostId(getRepoExecutionHostId(repo)) : false
}

function resolveRepoForResolvedWorktree(
  store: RuntimeStore,
  resolved: ResolvedWorktree
): Repo | undefined {
  const scope = parseWorkspaceKey(resolved.id)
  if (scope?.type === 'folder') {
    return undefined
  }
  const explicitHostId = normalizeExecutionHostId(resolved.hostId)
  if (explicitHostId) {
    const matched = createRepoRowExecutionHostLookup(store.getRepos()).byHost(
      resolved.repoId,
      explicitHostId
    )
    if (matched) {
      return matched
    }
  }
  return store.getRepo(resolved.repoId)
}

function buildOwnerOpenFiles(
  worktreePath: string,
  worktreeId: string,
  session: WorkspaceSessionState | null | undefined,
  openFileRelativePaths?: readonly string[]
): OpenWorkspaceFileInput[] {
  const sessionFiles = session?.openFilesByWorktree?.[worktreeId] ?? []
  const activeFileId = session?.activeFileIdByWorktree?.[worktreeId] ?? null
  const activeNorm = activeFileId !== null ? normalizeRuntimePathForComparison(activeFileId) : null
  const byNormalizedPath = new Map<string, OpenWorkspaceFileInput>()
  const orderedSession: OpenWorkspaceFileInput[] = []
  const activeSession: OpenWorkspaceFileInput[] = []
  for (const file of sessionFiles) {
    if (file.externalSshTargetId || file.runtimeEnvironmentId) {
      continue
    }
    const isActive =
      activeNorm !== null && normalizeRuntimePathForComparison(file.filePath) === activeNorm
    const entry: OpenWorkspaceFileInput = {
      filePath: file.filePath,
      active: isActive,
      ...(typeof file.dirtyDraftContent === 'string'
        ? { dirtyDraftContent: file.dirtyDraftContent }
        : {})
    }
    const norm = normalizeRuntimePathForComparison(file.filePath)
    if (!byNormalizedPath.has(norm)) {
      byNormalizedPath.set(norm, entry)
    }
    if (isActive) {
      activeSession.push(entry)
    } else {
      orderedSession.push(entry)
    }
  }

  const merged: OpenWorkspaceFileInput[] = []
  const seen = new Set<string>()
  for (let index = 0; index < (openFileRelativePaths?.length ?? 0); index += 1) {
    if (merged.length >= MAX_OWNER_OPEN_FILES) {
      break
    }
    const rel = openFileRelativePaths![index]!.replace(/\\/g, '/').replace(/^\/+/, '').trim()
    if (!rel || rel.includes('\0') || rel.startsWith('..')) {
      continue
    }
    const candidatePath = join(worktreePath, rel)
    const norm = normalizeRuntimePathForComparison(candidatePath)
    if (seen.has(norm)) {
      continue
    }
    seen.add(norm)
    const matched = byNormalizedPath.get(norm)
    merged.push({
      filePath: matched?.filePath ?? candidatePath,
      active: index === 0 || Boolean(matched?.active),
      ...(matched?.dirtyDraftContent !== undefined
        ? { dirtyDraftContent: matched.dirtyDraftContent }
        : {})
    })
  }
  for (const entry of [...activeSession, ...orderedSession]) {
    if (merged.length >= MAX_OWNER_OPEN_FILES) {
      break
    }
    const norm = normalizeRuntimePathForComparison(entry.filePath)
    if (seen.has(norm)) {
      continue
    }
    seen.add(norm)
    merged.push(entry)
  }
  return merged
}

/**
 * Serves read-only dictation vocabulary snapshots over local RPC/CLI (fail-closed unless the
 * owning repository opts in) and owner-side symbol scans for paired Orca desktop dictation.
 */
export class RuntimeDictationVocabularyController {
  constructor(private readonly deps: DictationVocabularyControllerDeps) {}

  async getVocabulary(
    params: { worktree?: string; limit?: number } = {},
    options: { allowRemoteForward?: boolean } = {}
  ): Promise<DictationVocabularySnapshot> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const readConversationTexts = this.deps.readConversationTexts ?? collectAgentConversationTexts
    const remoteDeps =
      options.allowRemoteForward === false
        ? undefined
        : (this.deps.remoteDeps ?? RUNTIME_REMOTE_WORKSPACE_VOCABULARY_DEPS)
    if (params.worktree) {
      const resolved = await this.deps.resolveWorkspaceSelector(params.worktree, {
        matchFolders: true
      })
      return resolveExternalDictationVocabulary({
        store,
        worktreeId: resolved.id,
        worktreePath: resolved.path,
        repo: resolveRepoForResolvedWorktree(store, resolved),
        session: this.deps.getWorkspaceSessionForWorktree(resolved.id),
        limit: params.limit,
        readConversationTexts,
        remoteDeps
      })
    }

    const activeSession = store.getWorkspaceSession()
    const activeWorktreeId =
      activeSession.activeWorktreeId ??
      activeSession.activeWorkspaceKey ??
      store.getUI?.()?.lastActiveWorktreeId ??
      null
    if (!activeWorktreeId) {
      return resolveExternalDictationVocabulary({
        store,
        worktreeId: null,
        limit: params.limit,
        readConversationTexts
      })
    }
    const worktreePath = await this.deps.resolveWorkspacePath(activeWorktreeId).catch(() => null)
    return resolveExternalDictationVocabulary({
      store,
      worktreeId: activeWorktreeId,
      worktreePath,
      session: this.deps.getWorkspaceSessionForWorktree(activeWorktreeId) ?? activeSession,
      limit: params.limit,
      readConversationTexts,
      remoteDeps
    })
  }

  /**
   * Owner-side workspace symbol scan for paired desktop built-in dictation.
   * Uses the race-safe root-bound scanner so symlinks outside the worktree and sensitive files
   * are always excluded on the owning host without altering editor `files.read` behavior.
   */
  async scanWorkspaceSymbols(
    params: { worktree: string; openFileRelativePaths?: readonly string[] },
    signal?: AbortSignal
  ): Promise<DictationWorkspaceSymbolsResult> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    if (signal?.aborted) {
      return { candidates: [], completed: false }
    }
    const resolved = await this.deps.resolveWorkspaceSelector(params.worktree, {
      matchFolders: true
    })
    if (isRemoteOwnedWorktree(store, resolved)) {
      return { candidates: [], completed: false }
    }
    const readConversationTexts = this.deps.readConversationTexts ?? collectAgentConversationTexts
    const session = this.deps.getWorkspaceSessionForWorktree(resolved.id)
    const openFiles = buildOwnerOpenFiles(
      resolved.path,
      resolved.id,
      session,
      params.openFileRelativePaths
    )
    return scanWorkspaceSymbolsWithStatus({
      worktreePath: resolved.path,
      openFiles,
      conversationTexts: readConversationTexts(resolved.id),
      signal
    })
  }
}
