import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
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
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import { ComposioIngressStore } from '../../../composio/composio-events-ingress'
import {
  BotFolderRefused,
  packBotFolder,
  unpackBotFolder,
  type PackedHome
} from '../../../bots/move/bot-move-folder'
import {
  checkMovedRecords,
  movedRecordStores,
  readMovingRecords
} from '../../../bots/move/bot-move-records'
import { botHomeFolder } from '../../../bots/workspaces/bot-home'
import { getDefaultBaseRefAsync } from '../../../git/refs/resolution/repo-default-base-ref'
import { hasLocalWorktreeBaseRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
import {
  chatMovePath,
  discardChatFile,
  holdTransfer,
  packChat,
  readChatChunk,
  removeUnusedTransfers,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import { agentSessionAttachmentStoreRoot } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  holdChatMoveInstall,
  releaseChatMoveInstall
} from '../../../updater/lifecycle/chat-move-install-hold'
import { invalidateAuthorizedRootsCacheForRepo } from '../../../workspaces/authorized-roots/registered-worktree-roots-scoped-invalidation'
import { extendOrcaWorktreeSettle } from '../../../workspaces/catalog/orca-worktree-mutation-echo'
import { packMoveBundle } from '../../../workspaces/chat-move/move-bundle'
import { MoveGitError, requireMove } from '../../../workspaces/chat-move/move-git'
import { moveWorkspaceParent, requireMoveSpace } from '../../../workspaces/chat-move/move-space'
import { createMoveWorkspace } from '../../../workspaces/chat-move/move-workspace'
import { resolveWorktreeCreateBase } from '../../../workspaces/creation/worktree-create-base'
import { withProjectWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { getRemoteServerUpdaterSnapshot } from '../../hosts/management/remote-server-updater'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import type { RpcContext } from '../core'
import {
  movesWithoutProject,
  moveSourceRepo,
  moveTargetRepo,
  sourceRefusal
} from './chat-move-check'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from './structured-sessions/creation/structured-agent-session-gate'

type Step = ChatMoveTransferParams['step']
const isPack = ({ action }: Step) => action === 'pack' || action === 'pack-bot'
type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>

/** One caller's move and the files it has here, until its release has removed them. */
type Move = { caller: string; files: Set<string>; released?: true }
const moves = new Map<string, Move>()

async function pack(
  ctx: RpcContext,
  host: Host,
  installationId: string,
  step: Extract<Step, { action: 'pack' }>,
  files: Set<string>,
  signal: AbortSignal
): Promise<ChatMoveTransferReply> {
  const { sessionId, botMove, project, held } = step
  const reason = await sourceRefusal(ctx, host, step)
  if (reason) {
    return { reason }
  }
  const { workspaceId } = host.deps.store.requireWritableRecord(sessionId).location
  requireMove(movesWithoutProject(workspaceId, botMove) === (project === null), 'changed')
  const db = host.deps.journalDatabase
  const { bots } = ctx.runtime.parts
  const botId = botMove ? bots.botOfWorkspace(workspaceId) : null
  const items = botId && (await bots.botItems.existingStore(false))
  const root = agentSessionAttachmentStoreRoot(db.stateDirectory)
  const uploads = items ? await items.botCommentUploads(botId, root) : []
  const { file, proof } = await packChat(db, sessionId, installationId, signal, uploads)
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

/** The home this computer packed last. Lost by a restart, then the next copy is a whole one. */
let lastHome: (PackedHome & { moveId: string }) | undefined

async function packBot(
  ctx: RpcContext,
  root: string,
  { botId, sessionIds, moveId, copy, since }: Extract<Step, { action: 'pack-bot' }>,
  files: Set<string>
): Promise<ChatMoveTransferReply> {
  const { records } = ctx.runtime.parts.bots
  const stores = movedRecordStores(ctx.runtime)
  const bot = records.list().find((each) => each.id === botId)
  requireMove(bot, 'changed')
  const shared = await new ComposioIngressStore().automationIds()
  if (
    stores.store.listAutomations().some((its) => its.bot?.botId === botId && shared.has(its.id))
  ) {
    // Its hook goes with it, and the other bots here would hear of no event any more.
    throw new BotFolderRefused('invalid', 'composio')
  }
  const id = randomUUID()
  files.add(id)
  const path = chatMovePath(root, { id }, 'out')
  await removeUnusedTransfers(root)
  const home = botHomeFolder(bot)
  const uploads = agentSessionAttachmentStoreRoot(root)
  const packing = holdTransfer(path, async () =>
    packBotFolder(
      home,
      path,
      await readMovingRecords(stores, bot, home, sessionIds, uploads),
      lastHome?.moveId === moveId && lastHome.copy === since ? lastHome : undefined
    )
  )
  const { leftOut, packed, ...file } = await packing.catch(async (error: unknown) => {
    await discardChatFile(root, { id })
    throw error
  })
  lastHome = { ...packed, moveId, copy }
  return { file: { id, ...file }, leftOut }
}

async function unpackBot(
  ctx: RpcContext,
  root: string,
  { file, move, copy }: Extract<Step, { action: 'unpack-bot' }>
): Promise<ChatMoveTransferReply> {
  const path = chatMovePath(root, file, 'in')
  const { records: bots } = ctx.runtime.parts.bots
  const leftOut = await holdTransfer(path, () =>
    bots.arrivals.keepHome(move, copy, async (to, records, earlier) => {
      await requireMoveSpace([{ path: to, bytes: file.byteLength }])
      const left = await unpackBotFolder(path, file, to, records, earlier)
      await checkMovedRecords(movedRecordStores(ctx.runtime), move.botId, records)
      return left
    })
  )
  return { leftOut }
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
    needs.push({ path: await moveWorkspaceParent(repo, store.getSettings()), bytes: workspace })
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
    if (!move && (step.action === 'hold' || isPack(step))) {
      move = { caller, files: new Set() }
      moves.set(id, move)
    }
    if (step.action === 'release') {
      return await release(ctx, id, move?.caller === caller ? move : undefined)
    }
    // A host that restarted knows no move, so no later piece of it lands here.
    requireMove(move?.caller === caller && !move.released, 'changed')
    const reply = await holdChatMoveInstall(id, () =>
      runStep(ctx, installationId, step, move, signal)
    )
    if ('reason' in reply && reply.reason === 'updating') {
      releaseChatMoveInstall(id)
    }
    if (isPack(step) && move.released) {
      await dropFiles(await requireInstalledStructuredHost(ctx), move.files)
      return { reason: 'changed' }
    }
    return reply
  } catch (error) {
    if (error instanceof BotFolderRefused) {
      return { reason: error.reason, path: error.path }
    }
    const message = error instanceof Error ? error.message : ''
    if (message === 'chat_move_too_large') {
      return { reason: 'size' }
    }
    if (message === 'chat_move_busy' || message === 'bot_move_changed') {
      return { reason: 'changed' }
    }
    return { reason: error instanceof MoveGitError ? error.reason : 'invalid' }
  }
}

async function release(ctx: RpcContext, id: string, move?: Move): Promise<ChatMoveTransferReply> {
  if (move) {
    move.released = true
    releaseChatMoveInstall(id)
    await dropFiles(await requireInstalledStructuredHost(ctx), move.files)
    moves.delete(id)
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
  move: Move,
  signal: AbortSignal
): Promise<ChatMoveTransferReply> {
  const { files } = move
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
  requireMove(!move.released, 'changed')
  switch (step.action) {
    case 'hold':
      await checkSpace(ctx, root, step.space!)
      return { ok: true }
    case 'pack':
      return pack(ctx, host, installationId, step, files, signal)
    case 'pack-bot':
      return packBot(ctx, root, step, files)
    case 'read':
      requireMove(files.has(step.file.id), 'changed')
      return readChatChunk(root, step.file, step.offset)
    case 'stage':
      if (step.offset === 0) {
        const taken = [...moves.values()].some((it) => it !== move && it.files.has(step.file.id))
        requireMove(!taken, 'changed')
        files.add(step.file.id)
      }
      requireMove(files.has(step.file.id), 'changed')
      return stageChatChunk(root, step.file, step.offset, step.data)
    case 'prepare':
      requireMove(files.has(step.file.id), 'changed')
      return prepare(ctx, root, step, signal)
    case 'unpack-bot':
      requireMove(files.has(step.file.id), 'changed')
      return unpackBot(ctx, root, step)
  }
}

export type Packed = Extract<ChatMoveTransferReply, { proof: string }>
export type Arrival = Extract<ChatMoveTransferReply, { workspaceId: string }>
type Failure = Extract<ChatMoveTransferReply, { reason: string }>

type Ends = Pick<ChatMoveIdentity, 'installationId' | 'targetInstallationId'> & { id: string }
type Local = (params: ChatMoveTransferParams, signal: AbortSignal) => Promise<ChatMoveTransferReply>
type Call = (source: boolean, step: Step, active?: AbortSignal) => Promise<ChatMoveTransferReply>
type Sent = {
  file: ChatMoveFile
  bundle?: Packed['bundle']
  /** What is unpacked beside the files. A home is unpacked elsewhere, and checks the room there. */
  beside: number
}

/** Packs there and sends here, in pieces. What is made of it runs inside commit, while both hosts still
 *  have their files and holds. */
async function withTransfer<P extends Sent, T>(
  local: Local,
  { id, installationId, targetInstallationId }: Ends,
  { from, to, repoId }: { from: string | null; to: string | null; repoId: string | null },
  pack: Step,
  packedOf: (reply: ChatMoveTransferReply) => P | null,
  signal: AbortSignal,
  commit: (packed: P, call: Call) => Promise<T>
): Promise<T | Failure> {
  const call: Call = async (source, step, active = signal) => {
    active.throwIfAborted()
    const env = source ? from : to
    const params = { installationId: source ? installationId : targetInstallationId, id, step }
    if (!env) {
      return local(params, active)
    }
    const { readMove } = await import('./chat-move-remote')
    return readMove(env, 'chatMove.transfer', params, ChatMoveTransferReply, active)
  }
  try {
    const ready = await call(false, { action: 'hold' })
    if (!('ok' in ready)) {
      return failureOf(ready)
    }
    const reply = await call(true, pack)
    const packed = packedOf(reply)
    if (!packed) {
      return failureOf(reply)
    }
    const files = [packed.file, ...(packed.bundle ? [packed.bundle.file] : [])]
    const space = {
      files: files.reduce((sum, { byteLength }) => sum + byteLength, packed.beside),
      workspace: packed.bundle?.workspaceBytes ?? 0,
      repoId
    }
    const fits = await call(false, { action: 'hold', space })
    if ('reason' in fits) {
      return fits
    }
    for (const file of files) {
      for (let offset = 0; offset < file.byteLength;) {
        const chunk = await call(true, { action: 'read', file, offset })
        if (!('data' in chunk)) {
          return failureOf(chunk)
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
    }
    return await commit(packed, call)
  } finally {
    const release = async (source: boolean) => {
      const { signal } = new AbortController()
      for (let left = 4; left; left--) {
        const reply = await call(source, { action: 'release' }, signal)
        if (!('reason' in reply)) {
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

const failureOf = (reply: ChatMoveTransferReply): Failure =>
  'reason' in reply ? reply : { reason: 'invalid' }

/** The lock, create and finish run inside commit. */
export function withChatTransfer<T>(
  local: Local,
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
  commit: (packed: Packed, arrival: Arrival | null) => Promise<T>
): Promise<T | Failure> {
  const { project, held, repoId } = route
  const { sessionId, botMove, targetSessionId: id } = identity
  return withTransfer(
    local,
    { ...identity, id },
    route,
    { action: 'pack', sessionId, botMove, project, held },
    (reply) => {
      if (!('proof' in reply)) {
        return null
      }
      requireMove(
        Boolean(project) === Boolean(reply.bundle) && Boolean(project) === Boolean(repoId)
      )
      // On arrival its pictures are unpacked beside it.
      return { ...reply, beside: reply.file.byteLength }
    },
    signal,
    async (packed, call) => {
      let arrival: Arrival | null = null
      if (packed.bundle && project && repoId) {
        const { file, commit } = packed.bundle
        const reply = await call(false, { action: 'prepare', file, commit, project, repoId })
        if (!('workspaceId' in reply)) {
          return failureOf(reply)
        }
        arrival = reply
      }
      signal.throwIfAborted()
      return commit(packed, arrival)
    }
  )
}

/** Sends the bot's files to where they wait for the move's decision, and names what doesn't come along. */
export const sendBotFolder = (
  local: Local,
  {
    move,
    copy,
    since,
    sessionIds
  }: { move: BotMoveIdentity; copy: number; since?: number; sessionIds: string[] },
  route: { from: string | null; to: string | null },
  signal: AbortSignal
): Promise<{ leftOut: string[] } | Failure> =>
  withTransfer(
    local,
    { ...move, id: randomUUID() },
    { ...route, repoId: null },
    { action: 'pack-bot', botId: move.botId, sessionIds, moveId: move.moveId, copy, since },
    (reply) =>
      'leftOut' in reply && reply.file ? { ...reply, file: reply.file, beside: 0 } : null,
    signal,
    async ({ file, leftOut }, call) => {
      const reply = await call(false, { action: 'unpack-bot', file, move, copy })
      return 'leftOut' in reply ? { leftOut: [...leftOut, ...reply.leftOut] } : failureOf(reply)
    }
  )
