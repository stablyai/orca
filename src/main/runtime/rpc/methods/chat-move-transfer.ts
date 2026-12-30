import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { composeWorktreeId } from '#shared/worktree/id'
import type {
  ChatMoveFile,
  ChatMoveIdentity
} from '#shared/rpc-contract/chat-move/chat-move-params'
import {
  ChatMoveTransferReply,
  type ChatMoveTransferParams
} from '#shared/rpc-contract/chat-move/chat-move-transfer'
import { getDefaultBaseRefAsync } from '../../../git/refs/resolution/repo-default-base-ref'
import { hasLocalWorktreeBaseRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
import {
  chatMovePath,
  discardChatFile,
  holdTransfer,
  packChat,
  readChatChunk,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import {
  holdChatMoveInstall,
  releaseChatMoveInstall
} from '../../../updater/lifecycle/chat-move-install-hold'
import { invalidateAuthorizedRootsCacheForRepo } from '../../../workspaces/authorized-roots/registered-worktree-roots-scoped-invalidation'
import { extendOrcaWorktreeSettle } from '../../../workspaces/catalog/orca-worktree-mutation-echo'
import { packMoveBundle } from '../../../workspaces/chat-move/move-bundle'
import { MoveGitError, requireMove } from '../../../workspaces/chat-move/move-git'
import { createMoveWorkspace } from '../../../workspaces/chat-move/move-workspace'
import { resolveWorktreeCreateBase } from '../../../workspaces/creation/worktree-create-base'
import { withProjectWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { getRemoteServerUpdaterSnapshot } from '../../hosts/management/remote-server-updater'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import type { RpcContext } from '../core'
import { moveSourceRepo, moveTargetRepo, sourceRefusal } from './chat-move-check'
import { requireInstalledStructuredHost } from './structured-sessions/creation/structured-agent-session-gate'

type Step = ChatMoveTransferParams['step']
type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>

async function pack(
  ctx: RpcContext,
  host: Host,
  installationId: string,
  step: Extract<Step, { action: 'pack' }>,
  signal: AbortSignal
): Promise<ChatMoveTransferReply> {
  const { sessionId, project } = step
  const reason = await sourceRefusal(ctx, host, sessionId)
  if (reason) {
    return { reason }
  }
  const { workspaceId } = host.deps.store.requireWritableRecord(sessionId).location
  requireMove(isFloatingWorkspaceId(workspaceId) === (project === null), 'changed')
  const db = host.deps.journalDatabase
  const { file, proof } = await packChat(db, sessionId, installationId, signal)
  const id = randomUUID()
  const path = chatMovePath(db.stateDirectory, { id }, 'out')
  try {
    if (!project) {
      return { file, proof }
    }
    const source = await moveSourceRepo(ctx, workspaceId, signal)
    if (source.reason || source.project !== project) {
      throw new MoveGitError('changed')
    }
    if (step.chatOnly) {
      return { file, proof }
    }
    return await holdTransfer(path, async () => {
      const { bundle } = await packMoveBundle(
        source.tree.path,
        path,
        source.remote.remoteName,
        id,
        signal
      )
      const hash = createHash('sha256')
      let byteLength = 0
      for await (const chunk of createReadStream(path, { signal })) {
        hash.update(chunk)
        byteLength += chunk.length
      }
      return {
        file,
        proof,
        bundle: { commit: bundle.commit, file: { id, byteLength, sha256: hash.digest('hex') } }
      }
    })
  } catch (error) {
    await Promise.all([
      discardChatFile(db.stateDirectory, file),
      discardChatFile(db.stateDirectory, { id })
    ])
    throw error
  }
}

async function prepare(
  ctx: RpcContext,
  root: string,
  step: Extract<Step, { action: 'prepare' }>,
  signal: AbortSignal
): Promise<ChatMoveTransferReply> {
  const match = await moveTargetRepo(ctx, step.project, signal)
  if (match.reason) {
    return match
  }
  const { repo } = match
  requireMove(repo && repo.id === step.repoId, 'changed')
  const { parts } = ctx.runtime
  const store = parts.host.requireStore()
  const path = chatMovePath(root, step.file, 'in')
  return holdTransfer(path, () =>
    withProjectWorktreeCreate(repo, async () => {
      const baseRef = await resolveWorktreeCreateBase({
        repoWorktreeBaseRef: repo.worktreeBaseRef,
        resolveDefaultBaseRef: () => getDefaultBaseRefAsync(repo.path),
        isBaseUsable: (base) => hasLocalWorktreeBaseRef(repo.path, base)
      })
      requireMove(baseRef)
      const target = { repo, store, settings: store.getSettings(), baseRef }
      const bundle = { id: step.file.id, commit: step.commit }
      const arrival = await createMoveWorkspace(target, path, bundle, signal)
      const workspaceId = composeWorktreeId(repo.id, arrival.path)
      parts.catalog.invalidateResolvedWorktreeCache()
      parts.catalog.invalidateWorktreeScanCacheForRepo(repo.id)
      invalidateAuthorizedRootsCacheForRepo(store, repo)
      extendOrcaWorktreeSettle(repo.id)
      try {
        const tree = await parts.catalog.showManagedWorktree(
          `id:${workspaceId}`,
          LOCAL_EXECUTION_HOST_ID
        )
        await parts.workspaceCreation.noteWorkspaceCreated(tree)
      } finally {
        parts.events.notifyWorktreesChanged(repo.id)
      }
      return { workspaceId, branch: arrival.branch, plainFiles: arrival.plainFiles }
    })
  )
}

export async function transferStep(
  ctx: RpcContext,
  { id, installationId, step }: ChatMoveTransferParams,
  signal: AbortSignal
): Promise<ChatMoveTransferReply> {
  try {
    signal.throwIfAborted()
    if (
      installationId !== (await loadOrCreateHostInstallationId(getRuntimeEnvironmentRegistryRoot()))
    ) {
      return { reason: 'wrong-host' }
    }
    if (step.action === 'release') {
      releaseChatMoveInstall(id)
    } else {
      holdChatMoveInstall(id)
      const { status } = await getRemoteServerUpdaterSnapshot(ctx.runtime.parts.host.getRuntimeId())
      if (status.state === 'downloaded' && status.installing) {
        releaseChatMoveInstall(id)
        return { reason: 'updating' }
      }
      if (step.action === 'hold') {
        return { ok: true }
      }
    }
    const host = await requireInstalledStructuredHost(
      ctx,
      step.action === 'pack' ? step.sessionId : undefined
    )
    const root = host.deps.journalDatabase.stateDirectory
    signal.throwIfAborted()
    switch (step.action) {
      case 'release':
        await Promise.all(step.files.map((file) => discardChatFile(root, file)))
        return { ok: true }
      case 'pack':
        return await pack(ctx, host, installationId, step, signal)
      case 'read':
        return await readChatChunk(root, step.file, step.offset)
      case 'stage': {
        if (step.offset === 0) {
          const disk = await statfs(root)
          requireMove(disk.bavail * disk.bsize >= step.file.byteLength, 'disk')
        }
        return await stageChatChunk(root, step.file, step.offset, step.data)
      }
      case 'prepare':
        return await prepare(ctx, root, step, signal)
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'chat_move_too_large') {
      return { reason: 'size' }
    }
    return { reason: error instanceof MoveGitError ? error.reason : 'invalid' }
  }
}

type Packed = Extract<ChatMoveTransferReply, { proof: string }>
type Arrival = Extract<ChatMoveTransferReply, { workspaceId: string }>
type Failure = Extract<ChatMoveTransferReply, { reason: string }>

/** The lock, create and finish run inside commit, while both hosts still have their files and holds. */
export async function withChatTransfer<T>(
  local: (params: ChatMoveTransferParams, signal: AbortSignal) => Promise<ChatMoveTransferReply>,
  identity: ChatMoveIdentity,
  route: { from: string | null; to: string | null; project: string | null; repoId: string | null },
  signal: AbortSignal,
  commit: (packed: Packed, arrival: Arrival | null) => Promise<T | 'repack'>
): Promise<T | Failure> {
  const { from, to, project, repoId } = route
  const files: ChatMoveFile[] = []
  const call = async (source: boolean, step: Step): Promise<ChatMoveTransferReply> => {
    const env = source ? from : to
    const installationId = source ? identity.installationId : identity.targetInstallationId
    const params = { installationId, id: identity.targetSessionId, step }
    const active = step.action === 'release' ? new AbortController().signal : signal
    if (!env) {
      return local(params, active)
    }
    const { readMove } = await import('./chat-move-remote')
    return readMove(env, 'chatMove.transfer', params, ChatMoveTransferReply, active)
  }
  try {
    const held = await call(false, { action: 'hold' })
    if (!('ok' in held)) {
      return 'reason' in held ? held : { reason: 'invalid' }
    }
    const packed = await call(true, { action: 'pack', sessionId: identity.sessionId, project })
    if (!('proof' in packed)) {
      return 'reason' in packed ? packed : { reason: 'invalid' }
    }
    files.push(packed.file)
    if (packed.bundle) {
      files.push(packed.bundle.file)
    }
    requireMove(Boolean(project) === Boolean(packed.bundle) && Boolean(project) === Boolean(repoId))
    const copy = async (file: ChatMoveFile): Promise<Failure | undefined> => {
      for (let offset = 0; offset < file.byteLength;) {
        const chunk = await call(true, { action: 'read', file, offset })
        if (!('data' in chunk)) {
          return 'reason' in chunk ? chunk : { reason: 'invalid' }
        }
        const staged = await call(false, { action: 'stage', file, offset, data: chunk.data })
        if ('reason' in staged) {
          return staged
        }
        requireMove(
          'size' in staged && staged.size === offset + Buffer.byteLength(chunk.data, 'base64')
        )
        offset = staged.size
      }
      return undefined
    }
    for (const file of files) {
      const failure = await copy(file)
      if (failure) {
        return failure
      }
    }
    let arrival: Arrival | null = null
    if (packed.bundle && project && repoId) {
      const reply = await call(false, { action: 'prepare', ...packed.bundle, project, repoId })
      if (!('workspaceId' in reply)) {
        return 'reason' in reply ? reply : { reason: 'invalid' }
      }
      arrival = reply
    }
    signal.throwIfAborted()
    const result = await commit(packed, arrival)
    if (result !== 'repack') {
      return result
    }
    // A new journal row can invalidate the chat without changing the prepared workspace.
    signal.throwIfAborted()
    const fresh = await call(true, {
      action: 'pack',
      sessionId: identity.sessionId,
      project,
      chatOnly: true
    })
    if (!('proof' in fresh)) {
      return 'reason' in fresh ? fresh : { reason: 'invalid' }
    }
    files.push(fresh.file)
    if (fresh.bundle || fresh.proof === packed.proof) {
      return { reason: 'changed' }
    }
    const failure = await copy(fresh.file)
    if (failure) {
      return failure
    }
    signal.throwIfAborted()
    const retry = await commit({ ...fresh, bundle: packed.bundle }, arrival)
    return retry === 'repack' ? { reason: 'changed' } : retry
  } finally {
    const release = { action: 'release', files } as const
    await Promise.all([call(true, release), call(false, release)])
  }
}
