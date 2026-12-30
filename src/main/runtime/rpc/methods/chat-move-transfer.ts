import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { composeWorktreeId } from '#shared/worktree/id'
import type { ChatMoveIdentity } from '#shared/rpc-contract/chat-move/chat-move-params'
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
import { moveWorkspaceRoot, requireMoveSpace } from '../../../workspaces/chat-move/move-space'
import { createMoveWorkspace } from '../../../workspaces/chat-move/move-workspace'
import { resolveWorktreeCreateBase } from '../../../workspaces/creation/worktree-create-base'
import { withProjectWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { getRemoteServerUpdaterSnapshot } from '../../hosts/management/remote-server-updater'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import type { RpcContext } from '../core'
import { moveSourceRepo, moveTargetRepo, sourceRefusal } from './chat-move-check'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from './structured-sessions/creation/structured-agent-session-gate'

type Step = ChatMoveTransferParams['step']
type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>

/** One caller's move and the files it has here, until its release. */
type Move = { caller: string; files: Set<string> }
const moves = new Map<string, Move>()

async function pack(
  ctx: RpcContext,
  host: Host,
  installationId: string,
  step: Extract<Step, { action: 'pack' }>,
  files: Set<string>,
  signal: AbortSignal
): Promise<ChatMoveTransferReply> {
  const { sessionId, project, held } = step
  const reason = await sourceRefusal(ctx, host, sessionId)
  if (reason) {
    return { reason }
  }
  const { workspaceId } = host.deps.store.requireWritableRecord(sessionId).location
  requireMove(isFloatingWorkspaceId(workspaceId) === (project === null), 'changed')
  const db = host.deps.journalDatabase
  const { file, proof } = await packChat(db, sessionId, installationId, signal)
  const id = randomUUID()
  files.add(file.id).add(id)
  const path = chatMovePath(db.stateDirectory, { id }, 'out')
  try {
    if (!project) {
      return { file, proof }
    }
    const source = await moveSourceRepo(ctx, workspaceId, signal)
    requireMove(!source.reason, 'changed')
    requireMove(source.projects.includes(project), 'changed')
    if (step.chatOnly) {
      return { file, proof }
    }
    return await holdTransfer(path, async () => {
      const { path: tree } = source.tree
      const packed = await packMoveBundle(tree, path, held, id, signal)
      const hash = createHash('sha256')
      let byteLength = 0
      for await (const chunk of createReadStream(path, { signal })) {
        hash.update(chunk)
        byteLength += chunk.length
      }
      return {
        file,
        proof,
        bundle: {
          commit: packed.bundle.commit,
          file: { id, byteLength, sha256: hash.digest('hex') },
          workspaceBytes: packed.bytes
        }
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
  const match = await moveTargetRepo(ctx, [step.project], signal)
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
      const { branch, plainFiles } = arrival
      const names = plainFiles.slice(0, 5)
      return { workspaceId, branch, plainFiles: { count: plainFiles.length, names } }
    })
  )
}

async function checkSpace(
  ctx: RpcContext,
  root: string,
  { files, workspace, repoId }: NonNullable<Extract<Step, { action: 'hold' }>['space']>
) {
  const store = ctx.runtime.parts.host.requireStore()
  const needs = [{ path: root, bytes: files }]
  if (repoId) {
    const repo = store.getRepo(repoId)
    requireMove(repo, 'changed')
    needs.push({ path: await moveWorkspaceRoot(repo, store.getSettings()), bytes: workspace })
  }
  await requireMoveSpace(needs)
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
    const caller = structuredCallerFor(ctx).callerKey
    let move = moves.get(id)
    if (!move && (step.action === 'hold' || step.action === 'pack')) {
      move = { caller, files: new Set() }
      moves.set(id, move)
    }
    if (step.action === 'release') {
      return await release(ctx, id, move?.caller === caller ? move : undefined)
    }
    // A host that restarted knows no move, so no later piece of it lands here.
    requireMove(move?.caller === caller, 'changed')
    const reply = await holdChatMoveInstall(id, () =>
      runStep(ctx, installationId, step, move, signal)
    )
    if (step.action === 'pack' && moves.get(id) !== move) {
      await dropFiles(await requireInstalledStructuredHost(ctx), move.files)
      return { reason: 'changed' }
    }
    return reply
  } catch (error) {
    if (error instanceof Error && error.message === 'chat_move_too_large') {
      return { reason: 'size' }
    }
    return { reason: error instanceof MoveGitError ? error.reason : 'invalid' }
  }
}

async function release(ctx: RpcContext, id: string, move?: Move): Promise<ChatMoveTransferReply> {
  if (move) {
    moves.delete(id)
    releaseChatMoveInstall(id)
    await dropFiles(await requireInstalledStructuredHost(ctx), move.files)
  }
  return { ok: true }
}

function dropFiles(host: Host, files: Set<string>) {
  const root = host.deps.journalDatabase.stateDirectory
  return Promise.all([...files].map((id) => discardChatFile(root, { id })))
}

async function runStep(
  ctx: RpcContext,
  installationId: string,
  step: Exclude<Step, { action: 'release' }>,
  { files }: Move,
  signal: AbortSignal
): Promise<ChatMoveTransferReply> {
  const { status } = await getRemoteServerUpdaterSnapshot(ctx.runtime.parts.host.getRuntimeId())
  if (status.state === 'downloaded' && status.installing) {
    return { reason: 'updating' }
  }
  if (step.action === 'hold' && !step.space) {
    return { ok: true }
  }
  const sessionId = step.action === 'pack' ? step.sessionId : undefined
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const root = host.deps.journalDatabase.stateDirectory
  signal.throwIfAborted()
  switch (step.action) {
    case 'hold':
      await checkSpace(ctx, root, step.space!)
      return { ok: true }
    case 'pack':
      return pack(ctx, host, installationId, step, files, signal)
    case 'read':
      requireMove(files.has(step.file.id), 'changed')
      return readChatChunk(root, step.file, step.offset)
    case 'stage':
      if (step.offset === 0) {
        files.add(step.file.id)
      }
      requireMove(files.has(step.file.id), 'changed')
      return stageChatChunk(root, step.file, step.offset, step.data)
    case 'prepare':
      requireMove(files.has(step.file.id), 'changed')
      return prepare(ctx, root, step, signal)
  }
}

type Packed = Extract<ChatMoveTransferReply, { proof: string }>
type Arrival = Extract<ChatMoveTransferReply, { workspaceId: string }>
type Failure = Extract<ChatMoveTransferReply, { reason: string }>

/** The lock, create and finish run inside commit, while both hosts still have their files and holds. */
export async function withChatTransfer<T>(
  local: (params: ChatMoveTransferParams, signal: AbortSignal) => Promise<ChatMoveTransferReply>,
  identity: ChatMoveIdentity,
  route: {
    from: string | null
    to: string | null
    project: string | null
    /** The target's answer from the check: what the pack may leave out. */
    held: string[]
    repoId: string | null
  },
  signal: AbortSignal,
  commit: (packed: Packed, arrival: Arrival | null) => Promise<T | 'repack'>
): Promise<T | Failure> {
  const { from, to, project, held, repoId } = route
  const call = async (
    source: boolean,
    step: Step,
    active = signal
  ): Promise<ChatMoveTransferReply> => {
    active.throwIfAborted()
    const env = source ? from : to
    const installationId = source ? identity.installationId : identity.targetInstallationId
    const params = { installationId, id: identity.targetSessionId, step }
    if (!env) {
      return local(params, active)
    }
    const { readMove } = await import('./chat-move-remote')
    return readMove(env, 'chatMove.transfer', params, ChatMoveTransferReply, active)
  }
  try {
    const ready = await call(false, { action: 'hold' })
    if (!('ok' in ready)) {
      return 'reason' in ready ? ready : { reason: 'invalid' }
    }
    const packed = await call(true, {
      action: 'pack',
      sessionId: identity.sessionId,
      project,
      held
    })
    if (!('proof' in packed)) {
      return 'reason' in packed ? packed : { reason: 'invalid' }
    }
    const files = [packed.file, ...(packed.bundle ? [packed.bundle.file] : [])]
    requireMove(Boolean(project) === Boolean(packed.bundle) && Boolean(project) === Boolean(repoId))
    const space = {
      // The chat's file twice: on arrival its pictures are unpacked beside it.
      files: files.reduce((sum, { byteLength }) => sum + byteLength, packed.file.byteLength),
      workspace: packed.bundle?.workspaceBytes ?? 0,
      repoId
    }
    const fits = await call(false, { action: 'hold', space })
    if ('reason' in fits) {
      return fits
    }
    const copy = async (file: Packed['file']): Promise<Failure | undefined> => {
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
      const { file, commit } = packed.bundle
      const reply = await call(false, { action: 'prepare', file, commit, project, repoId })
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
      held,
      chatOnly: true
    })
    if (!('proof' in fresh)) {
      return 'reason' in fresh ? fresh : { reason: 'invalid' }
    }
    if (fresh.bundle || fresh.proof === packed.proof) {
      return { reason: 'changed' }
    }
    const room = await call(false, {
      action: 'hold',
      space: { files: 2 * fresh.file.byteLength, workspace: 0, repoId: null }
    })
    if ('reason' in room) {
      return room
    }
    const failure = await copy(fresh.file)
    if (failure) {
      return failure
    }
    signal.throwIfAborted()
    const retry = await commit({ ...fresh, bundle: packed.bundle }, arrival)
    return retry === 'repack' ? { reason: 'changed' } : retry
  } finally {
    const release = async (source: boolean) => {
      const { signal } = new AbortController()
      for (let left = 4; left; left--) {
        const reply = await call(source, { action: 'release' }, signal)
        if (!('reason' in reply) || reply.reason !== 'offline') {
          return
        }
        await delay(500)
      }
    }
    // The chat goes on without waiting for a computer that may be gone.
    const [here, there] = from ? [false, true] : [true, false]
    const other = release(there).catch(() => {})
    await Promise.all([release(here), from || to ? null : other])
  }
}
