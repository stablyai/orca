// Add project from the phone: the host's own repo.add / clone / create, so its rules (clone name from the URL,
// taken folders, name checks, dedupe, Windows-drive refusal) stay the host's.
import * as z from 'zod'
import type { MobileWorkspaceRepo } from '../new-workspace/creation/forms/new-worktree-modal-types'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { readHostDirectory } from '../host-folders/host-directory-read'

// Desktop's budgets for the same calls: an add is a few Git reads, a create runs git init, a clone downloads.
const ADD_TIMEOUT_MS = 15_000
const CANCEL_CLONE_TIMEOUT_MS = 30_000
const CREATE_TIMEOUT_MS = 60_000
export const CLONE_TIMEOUT_MS = 10 * 60_000

const admittedRepo = z.looseObject({ id: z.string(), path: z.string(), displayName: z.string() })

function asWorkspaceRepo(repo: z.output<typeof admittedRepo>): MobileWorkspaceRepo {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: repo.add/clone/create answer the host's Repo record, and MobileWorkspaceRepo is a view of its fields, as repo.list rows are read.
  return repo as MobileWorkspaceRepo
}

const repoAddRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.add',
    method: 'repo.add',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('added-repo', z.looseObject({ repo: admittedRepo }))
  })
)

/** Registers a folder the host already has: a Git checkout, or with `folder` a plain folder project. */
export async function addHostProject(
  client: RpcClient,
  path: string,
  kind: 'git' | 'folder'
): Promise<MobileWorkspaceRepo> {
  const reply = repoAddRun.interpret(
    await repoAddRun.request(client, { path, kind }, { timeoutMs: ADD_TIMEOUT_MS })
  )
  return asWorkspaceRepo(reply.repo)
}

const repoCloneRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.clone',
    method: 'repo.clone',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cloned-repo', z.looseObject({ repo: admittedRepo }))
  })
)

const repoCancellableCloneRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.clone-cancellable',
    method: 'repo.cloneCancellable',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'clone-outcome',
      z.union([z.object({ repo: admittedRepo }), z.object({ cancelled: z.literal(true) })])
    )
  })
)

export type CancelHostProjectCloneOutcome = 'cancelled' | 'finished' | 'unconfirmed'

const repoCloneCancelRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.clone-cancel',
    method: 'repo.cloneCancel',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'clone-cancellation',
      z.looseObject({
        cancelled: z.boolean(),
        outcome: z.enum(['cancelled', 'finished', 'unconfirmed']).optional()
      })
    )
  })
)

export async function cancelHostProjectClone(
  client: RpcClient,
  operationId: string
): Promise<CancelHostProjectCloneOutcome> {
  const result = repoCloneCancelRun.interpret(
    await repoCloneCancelRun.request(
      client,
      { operationId },
      { timeoutMs: CANCEL_CLONE_TIMEOUT_MS }
    )
  )
  if (result.outcome) {
    return result.outcome
  }
  return result.cancelled ? 'cancelled' : 'unconfirmed'
}

export type CloneTarget = { url: string; destination: string; folderName?: string }

export async function cloneHostProject(
  client: RpcClient,
  target: CloneTarget,
  operationId?: string
): Promise<MobileWorkspaceRepo | null> {
  if (operationId) {
    const reply = repoCancellableCloneRun.interpret(
      await repoCancellableCloneRun.request(
        client,
        { ...target, operationId },
        { timeoutMs: CLONE_TIMEOUT_MS }
      )
    )
    return 'repo' in reply ? asWorkspaceRepo(reply.repo) : null
  }
  const reply = repoCloneRun.interpret(
    await repoCloneRun.request(client, target, { timeoutMs: CLONE_TIMEOUT_MS })
  )
  return asWorkspaceRepo(reply.repo)
}

const cloneTargetCheck = z.discriminatedUnion('status', [
  z.looseObject({
    status: z.literal('free'),
    folderName: z.string(),
    existingDirectory: z.literal(true).optional()
  }),
  z.looseObject({
    status: z.literal('taken'),
    folderName: z.string(),
    reason: z.string(),
    // Null when every suggestion is taken too.
    suggestedFolderName: z.string().nullable().optional()
  })
])

const repoCheckCloneTargetRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.check-clone-target',
    method: 'repo.checkCloneTarget',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('clone-target', z.looseObject({ target: cloneTargetCheck }))
  })
)

export type CloneTargetCheck = z.output<typeof cloneTargetCheck>

/** The folder the host would clone into, and whether it is free; the host derives the name from the URL. */
export async function checkHostCloneTarget(
  client: RpcClient,
  target: CloneTarget
): Promise<CloneTargetCheck> {
  return repoCheckCloneTargetRead.interpret(await repoCheckCloneTargetRead.request(client, target))
    .target
}

const repoCreateRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.create',
    method: 'repo.create',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    // A refused create answers its reason as data, in English for every client.
    read: rpcResultVariant(
      'created-repo',
      z.union([
        z.looseObject({ repo: admittedRepo }).transform(({ repo }) => ({ repo, error: null })),
        z.looseObject({ error: z.string() }).transform(({ error }) => ({ repo: null, error }))
      ])
    )
  })
)

export async function createHostProject(
  client: RpcClient,
  parentPath: string,
  name: string
): Promise<MobileWorkspaceRepo> {
  const reply = repoCreateRun.interpret(
    await repoCreateRun.request(
      client,
      { parentPath, name, kind: 'git' },
      { timeoutMs: CREATE_TIMEOUT_MS }
    )
  )
  if (reply.repo === null) {
    throw new Error(reply.error)
  }
  return asWorkspaceRepo(reply.repo)
}

const repoDefaultCreateParentRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.default-create-parent',
    method: 'repo.defaultCreateParent',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('create-parent', z.looseObject({ parentPath: z.string() }))
  })
)

/** Where new projects go on the host: its configured location, else `<home>/orca/projects`. */
export async function readHostDefaultCreateParent(client: RpcClient): Promise<string> {
  return repoDefaultCreateParentRead.interpret(await repoDefaultCreateParentRead.request(client))
    .parentPath
}

/** Where new projects go on a host, and its home so paths read with `~`. */
export type HostPlaces = { home: string; pathFlavor: 'posix' | 'win32'; defaultParent: string }
export async function readHostPlaces(host: { client: RpcClient }): Promise<HostPlaces> {
  const [home, defaultParent] = await Promise.all([
    readHostDirectory(host.client, '~'),
    readHostDefaultCreateParent(host.client)
  ])
  return { home: home.resolvedPath, pathFlavor: home.pathFlavor, defaultParent }
}

/** The host's own words for a refused add, clone or create. */
export function admissionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
