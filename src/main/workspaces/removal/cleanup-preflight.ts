import type { RpcContext } from '../../runtime/rpc/core'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-path-blocked-distro'
import { checkPersistedChatsExist } from '../cleanup/workspace-cleanup-bot-usage-limit'
import { lstat } from 'node:fs/promises'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { RuntimeTerminalSummary } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { CleanupConditions } from '#shared/rpc-contract/workspaces/cleanup-preconditions'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { holdsUnsavedText } from '#shared/workspace-session/repeated-editor-files'
import { worktreeIdentityKey } from '#shared/worktree/id'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { observeStructuredSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { WorktreeStatusRefusal } from '../../git/worktrees/removal/worktree-removal-preflight'
import { listWorktreePtyIds } from '../cleanup/workspace-cleanup-terminal-activity'
import { listClientUnsavedEditorWorktreeIds } from '../cleanup/workspace-cleanup-client-unsaved-editors'
import {
  botOrchestrationSnapshotOf,
  hasBotOrchestrationHold
} from '../cleanup/scan/workspace-cleanup-bot-orchestration'
import { cleanupGate, cleanupTarget, type CleanupTarget } from './cleanup-gate'
import { backgroundRemovalSettlement } from './worktree-background-removal'
import { pendingWorktreeRemovals } from './worktree-removal-table'
import { profileDraftHolds } from './guarded-cleanup'
import { dispatchCleanupProof } from './dispatch-cleanup-proof'
import { guardedGitPreflight } from './guarded-git-preflight'

type Operation = 'worktree.rm' | 'worktree.archive' | 'folderWorkspace.delete' | 'terminal.closeAll'
type Reason =
  | 'pinned'
  | 'revision_mismatch'
  | 'head_mismatch'
  | 'instance_mismatch'
  | 'session_active'
  | 'dispatch_reassigned'
  | 'dispatch_not_released'
  | 'ownership_unverifiable'
  | 'unsaved_changes'
  | 'attached_conversation'
  | 'removal_in_progress'
  | 'git_locked'

class CleanupRefusal extends Error {
  readonly code: string
  readonly data
  constructor(operation: Operation, reason: Reason) {
    super(`Workspace kept (${reason}). Inspect the workspace before retrying.`)
    this.code =
      operation === 'terminal.closeAll'
        ? 'terminal_precondition_failed'
        : 'worktree_precondition_failed'
    this.data = { skipped: true, effectsApplied: false, reason }
  }
}

async function readCleanupRows(path: string, worktreeId: string) {
  try {
    await lstat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
  return orchestrationReader().readFile(path, 'guardedCleanupRows', { worktreeId })
}

async function checkSessions(
  runtime: OrcaRuntimeService,
  target: CleanupTarget,
  attached: readonly RuntimeTerminalSummary[],
  dispatch?: string
): Promise<Reason | null> {
  const store = runtime.parts.host.requireStore()
  const key = worktreeIdentityKey(target.id)
  if (listClientUnsavedEditorWorktreeIds(runtime).has(target.id)) {
    return 'unsaved_changes'
  }
  for (const host of store.getWorkspaceSessionHostIds()) {
    const session = store.getWorkspaceSession(host)
    if (dispatch && host === target.host) {
      const tabs = session.tabsByWorktree?.[target.id] ?? []
      if (tabs.some((t) => !attached.some((a) => a.tabId === t.id))) {
        return 'ownership_unverifiable'
      }
      if (
        Object.values(session.sleepingAgentSessionsByPaneKey ?? {}).some(
          (r) => r.worktreeId === target.id && !attached.some((a) => a.tabId === r.tabId)
        )
      ) {
        return 'ownership_unverifiable'
      }
    }
    for (const [id, files] of Object.entries(session.openFilesByWorktree ?? {})) {
      if (worktreeIdentityKey(id) === key && files.some((file) => holdsUnsavedText(file))) {
        return 'unsaved_changes'
      }
    }
  }
  const evidence = await readCleanupRows(
    runtime.parts.orchestration.orchestrationDbPath(),
    target.id
  )
  if (evidence?.mailPending) {
    return 'session_active'
  }
  const snapshot = botOrchestrationSnapshotOf(evidence?.rows ?? null, { bots: [], records: null })
  if (snapshot.status === 'unverified') {
    return 'ownership_unverifiable'
  }
  const updates = new Map<string, number>()
  const host = getStructuredAgentSessionHost()
  if (!host && (await checkPersistedChatsExist(getProfileUserDataPath()))) {
    return 'ownership_unverifiable'
  }
  for (const record of host?.deps.store.listConversations() ?? []) {
    if (
      record.location.executionHostId !== target.host ||
      worktreeIdentityKey(record.location.workspaceId) !== key
    ) {
      continue
    }
    const { status } = observeStructuredSession(record.sessionId)
    if (status === 'live') {
      return 'session_active'
    }
    if (status !== 'exited') {
      return 'ownership_unverifiable'
    }
    updates.set(record.sessionId, record.updatedAt)
  }
  if (dispatch) {
    if (!evidence) {
      return 'ownership_unverifiable'
    }
    const proof = dispatchCleanupProof(evidence.rows, target, dispatch, attached, updates)
    if (typeof proof === 'string') {
      return proof
    }
  }
  if (snapshot.status === 'ok' && hasBotOrchestrationHold(snapshot.byWorktreeId.get(target.id))) {
    return 'dispatch_not_released'
  }
  return null
}

export async function guardedCleanup<T>(
  runtime: OrcaRuntimeService,
  operation: Operation,
  selector: string,
  p: CleanupConditions,
  run: (id: string, recheck: () => Promise<void>) => Promise<T>,
  callerInside = false,
  context?: Pick<RpcContext, 'caller' | 'requestId' | 'callerScope'>,
  capturedInstance?: string
): Promise<T> {
  const refuse = (reason: Reason): never => {
    throw new CleanupRefusal(operation, reason)
  }
  let release: (() => void) | undefined
  let executing = false
  let reason: Reason | undefined
  let identity: CleanupTarget | undefined
  let outcome = 'failed'
  try {
    if (context?.callerScope && !['owner', 'runtime-paired'].includes(context.callerScope.kind)) {
      return refuse('ownership_unverifiable')
    }
    if (callerInside) {
      return refuse('session_active')
    }
    const row = await runtime.parts.catalog.showManagedWorktree(selector, undefined, {
      matchFolders: true
    })
    const folderId = folderIdOfSelector(row.id)
    const instance = row.instanceId ?? folderId
    const observedInstance = folderId ? cleanupGate.folderInstance(folderId, row.path) : instance
    const target = cleanupTarget(
      row.id,
      row.identity?.executionHostId ?? row.hostId,
      instance,
      row.path
    )
    identity = target
    if (capturedInstance && capturedInstance !== instance) {
      return refuse('instance_mismatch')
    }
    if (await blockedWslDistroForPath(row.path)) {
      return refuse('ownership_unverifiable')
    }
    if (target.host !== 'local' || !instance) {
      return refuse('ownership_unverifiable')
    }
    release = cleanupGate.reserve(target)
    const revision = cleanupGate.revision(target)
    const store = runtime.parts.host.requireStore()
    const repo = store
      .getRepos()
      .find((r) => r.id === row.repoId && getRepoExecutionHostId(r) === target.host)
    const folder = !!folderIdOfSelector(row.id) || !!(repo && isFolderRepo(repo))
    if (folder && (p.expectHead || p.expectReleasedDispatch)) {
      throw Object.assign(new Error('invalid_argument'), { code: 'invalid_argument' })
    }
    if (row.taskFolderMembers?.length || row.ephemeralVmCheckoutMode) {
      return refuse('ownership_unverifiable')
    }
    const check = async () => {
      if (pendingWorktreeRemovals.has(row.id) || pendingWorktreeRemovals.ownsCheckout(row.id)) {
        return refuse('removal_in_progress')
      }
      const live = await runtime.parts.catalog.showManagedWorktree(`id:${row.id}`, undefined, {
        matchFolders: true
      })
      if (
        (folderId && cleanupGate.folderInstance(folderId, live.path) !== observedInstance) ||
        live.id !== row.id ||
        live.path !== row.path ||
        live.hostId !== row.hostId ||
        (live.instanceId ?? folderIdOfSelector(live.id)) !== instance ||
        (p.expectInstance && p.expectInstance !== observedInstance)
      ) {
        return refuse('instance_mismatch')
      }
      if ((p.expectUnpinned || p.expectReleasedDispatch) && live.isPinned) {
        return refuse('pinned')
      }
      if (p.expectRevision && p.expectRevision !== revision) {
        return refuse('revision_mismatch')
      }
      await checkIdle(runtime, target, p, refuse)
      if (cleanupGate.revision(target) !== revision) {
        return refuse('revision_mismatch')
      }
    }
    await check()
    const git = !folder && operation !== 'terminal.closeAll'
    if (git && !repo) {
      return refuse('ownership_unverifiable')
    }
    const verify =
      git && repo
        ? await guardedGitPreflight(
            repo.path,
            row.path,
            p.expectHead,
            getLocalProjectWorktreeGitOptions(store, repo).wslDistro
          )
        : undefined
    await check()
    executing = true
    const recheck = async () => {
      await verify?.()
      await check()
    }
    cleanupGate.bindRecheck(target, recheck)
    const result = await run(row.id, recheck)
    cleanupGate.changed(target)
    if (operation === 'worktree.rm' || operation === 'folderWorkspace.delete') {
      cleanupGate.forget(target)
    }
    outcome = 'completed'
    return result
  } catch (error) {
    if (executing) {
      if (error instanceof CleanupRefusal) {
        throw new Error('Workspace changed during cleanup. Inspect its state before retrying.')
      }
      throw error
    }
    if (error instanceof Error && error.message === 'invalid_argument') {
      throw error
    }
    reason = refusalReason(error)
    outcome = 'skipped'
    return refuse(reason)
  } finally {
    try {
      if (executing && identity) {
        await backgroundRemovalSettlement(identity.id)
      }
    } finally {
      release?.()
    }
    auditCleanup(operation, context, identity, p, outcome, reason)
  }
}

function refusalReason(error: unknown): Reason {
  if (error instanceof CleanupRefusal) {
    return error.data.reason
  }
  if (error instanceof WorktreeStatusRefusal) {
    return 'unsaved_changes'
  }
  if (error instanceof Error) {
    switch (error.message) {
      case 'workspace_busy':
        return 'session_active'
      case 'removal_in_progress':
      case 'head_mismatch':
      case 'git_locked':
        return error.message
    }
  }
  return 'ownership_unverifiable'
}

async function checkIdle(
  runtime: OrcaRuntimeService,
  target: CleanupTarget,
  p: CleanupConditions,
  refuse: (reason: Reason) => never
) {
  const store = runtime.parts.host.requireStore()
  const provider = runtime.parts.host.getLocalProvider()
  if (!provider) {
    return refuse('ownership_unverifiable')
  }
  let attached: readonly RuntimeTerminalSummary[] = []
  if (
    (
      await listWorktreePtyIds(runtime, provider, target.id, (listed) => {
        if (
          listed.totalCount > listed.terminals.length ||
          listed.terminals.some((t) => !t.verdict)
        ) {
          return refuse('ownership_unverifiable')
        }
        if (listed.terminals.some((t) => t.connected || t.verdict === 'live')) {
          return refuse('session_active')
        }
        attached = listed.terminals
      })
    ).size
  ) {
    return refuse('session_active')
  }
  const blocker = await checkSessions(runtime, target, attached, p.expectReleasedDispatch)
  if (blocker) {
    return refuse(blocker)
  }
  const directory = store.getProfileStorageDirectory()
  if (!directory || (await profileDraftHolds(directory).inspect(target)) !== 'clear') {
    return refuse('ownership_unverifiable')
  }
}

function auditCleanup(
  operation: Operation,
  context: Pick<RpcContext, 'caller' | 'requestId' | 'callerScope'> | undefined,
  identity: CleanupTarget | undefined,
  p: CleanupConditions,
  outcome: string,
  reason?: Reason
) {
  console.info('[guarded cleanup]', {
    operation,
    source: context?.caller?.kind ?? 'runtime',
    request: context?.requestId,
    device: context?.caller?.kind === 'paired-device' ? context.caller.deviceId : undefined,
    host: identity?.host,
    id: identity?.id,
    instance: identity?.instance,
    conditions: Object.keys(p),
    outcome,
    reason
  })
}
