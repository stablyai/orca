import * as z from 'zod'
import { relativePathInsideRoot } from '../../../../src/shared/file-access/cross-platform-path'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileFileTabDocRpcSender } from './mobile-file-tab-doc-operations'

const fileScope = z.object({
  mobileFileRoot: z.string().optional(),
  worktree: z.object({ path: z.string() })
})

type ScopeClient = MobileFileTabDocRpcSender &
  Partial<Pick<RpcClient, 'getGeneration' | 'getLastConnectedAt' | 'getState'>>

// Retain only the last workspace per client, including a pending lookup shared by concurrent tabs.
const scopes = new WeakMap<
  ScopeClient,
  {
    worktreeId: string
    generation: number | undefined
    connectedAt: number | null | undefined
    read: Promise<z.infer<typeof fileScope>>
  }
>()

async function readScope(client: ScopeClient, worktreeId: string) {
  const info = await client.sendRequest('worktree.show', { worktree: `id:${worktreeId}` })
  if (!info.ok) {
    throw new Error(info.error.message)
  }
  return fileScope.parse(info.result)
}

function currentScope(client: ScopeClient, worktreeId: string) {
  // The last connection timestamp stays unchanged while reads queue for a new socket.
  if (client.getState && client.getState() !== 'connected') {
    scopes.delete(client)
    return readScope(client, worktreeId)
  }
  const generation = client.getGeneration?.()
  const connectedAt = client.getLastConnectedAt?.()
  const cached = scopes.get(client)
  if (
    cached?.worktreeId === worktreeId &&
    cached.generation === generation &&
    cached.connectedAt === connectedAt
  ) {
    return cached.read
  }
  const read = readScope(client, worktreeId).catch((error: unknown) => {
    if (scopes.get(client)?.read === read) {
      scopes.delete(client)
    }
    throw error
  })
  scopes.set(client, { worktreeId, generation, connectedAt, read })
  return read
}

// Git addresses checkout paths. Only the host knows whether this socket reads files relative to the task.
export async function mobileTaskFilePath(
  client: ScopeClient,
  worktreeId: string,
  relativePath: string,
  absolutePath?: string
): Promise<string> {
  const { mobileFileRoot, worktree } = await currentScope(client, worktreeId)
  if (!mobileFileRoot) {
    return relativePath
  }
  if (absolutePath) {
    return relativePathInsideRoot(mobileFileRoot, absolutePath) ?? relativePath
  }
  const prefix = relativePathInsideRoot(mobileFileRoot, worktree.path)
  return prefix ? `${prefix}/${relativePath}` : relativePath
}
