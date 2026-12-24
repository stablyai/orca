import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { AiVaultSessionPathRemover } from '../../ai-vault/deletion/session-delete'
import {
  configureRemoteAiVaultSessionDelete,
  deleteHostAiVaultSession,
  ensureAntigravitySlotDeleteOwnership
} from '../../ai-vault/deletion/host-session-delete'
import { parseRoutableExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  AiVaultDeleteSessionArgs,
  AiVaultLocalSessionChange,
  AiVaultDeleteSessionResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'

export type RuntimeAiVaultSessionDeleter = (
  environmentId: string,
  args: AiVaultDeleteSessionArgs
) => Promise<AiVaultDeleteSessionResult>

// Inject invalidation because ai-vault.ts owns the multi-host cache choice.
type AiVaultDeleteDeps = {
  onLocalSessionDeleted?: AiVaultLocalSessionChange
  invalidateMultiHostListCache: () => void
  invalidateBackgroundCache?: (paths: string[]) => Promise<void>
  ensureStructuredSessionOwnership?: () => Promise<void>
  deleteRuntimeSession?: RuntimeAiVaultSessionDeleter
  removePath?: AiVaultSessionPathRemover
}

let runtimeSessionDeleter: RuntimeAiVaultSessionDeleter | undefined

/** Main wires the saved-server transport here; without it a server-hosted row cannot be deleted. */
export function configureRuntimeAiVaultSessionDelete(
  deleter: RuntimeAiVaultSessionDeleter | undefined
): void {
  runtimeSessionDeleter = deleter
}

const unavailableTrash: AiVaultSessionPathRemover = () =>
  Promise.reject(new Error('Trash is unavailable.'))

export function registerAiVaultDeleteHandler(
  deps: AiVaultDeleteDeps,
  ipc: IpcHandleRegistrar,
  options?: Pick<
    AiVaultDeleteDeps,
    'removePath' | 'ensureStructuredSessionOwnership' | 'onLocalSessionDeleted'
  >
): void {
  const wiredDeps: AiVaultDeleteDeps = {
    ...deps,
    onLocalSessionDeleted: options?.onLocalSessionDeleted ?? deps.onLocalSessionDeleted,
    removePath: options?.removePath ?? deps.removePath,
    ensureStructuredSessionOwnership:
      options?.ensureStructuredSessionOwnership ?? deps.ensureStructuredSessionOwnership
  }
  ipc.handle('aiVault:deleteSession', (_event, args?: AiVaultDeleteSessionArgs) =>
    deleteAiVaultSession(args, wiredDeps)
  )
  // A paired client deleting on this desktop gets the same Trash and cache fencing as a local delete.
  configureRemoteAiVaultSessionDelete({
    removePath: wiredDeps.removePath ?? unavailableTrash,
    onLocalSessionDeleted: wiredDeps.onLocalSessionDeleted,
    invalidateMultiHostListCache: wiredDeps.invalidateMultiHostListCache,
    invalidateBackgroundCache: wiredDeps.invalidateBackgroundCache
  })
}

/** Delete on the session's own host: this computer's Trash, or the owning runtime's RPC. */
export async function deleteAiVaultSession(
  args: AiVaultDeleteSessionArgs | undefined,
  deps: AiVaultDeleteDeps
): Promise<AiVaultDeleteSessionResult> {
  const host = parseRoutableExecutionHostId(args?.executionHostId)
  if (args && host?.kind === 'runtime') {
    const deleteRuntimeSession = deps.deleteRuntimeSession ?? runtimeSessionDeleter
    if (!deleteRuntimeSession) {
      return { outcome: 'rejected', agent: args.agent, reason: 'non-local-host' }
    }
    const result = await deleteRuntimeSession(host.environmentId, args)
    if (result.outcome === 'deleted') {
      // Full invalidation also fences scans already in flight from re-caching the deleted row.
      deps.invalidateMultiHostListCache()
    }
    return result
  }
  const hostFailed = await ensureAntigravitySlotDeleteOwnership(
    args,
    deps.ensureStructuredSessionOwnership
  )
  if (hostFailed) {
    return hostFailed
  }
  return deleteHostAiVaultSession(args, {
    removePath: deps.removePath ?? unavailableTrash,
    onLocalSessionDeleted: deps.onLocalSessionDeleted,
    invalidateMultiHostListCache: deps.invalidateMultiHostListCache,
    invalidateBackgroundCache: deps.invalidateBackgroundCache
  })
}
