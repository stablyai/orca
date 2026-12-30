import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { cleanupGate, cleanupTarget } from './cleanup-gate'
import { profileDraftHolds } from './guarded-cleanup'

export type DraftRequest = { worktreeId: string; proof: string; grant?: string; instance?: string }
export type DraftReply = { tracked: false } | { tracked: true; instance: string; grant: string }

export async function changeDraftHold(
  runtime: OrcaRuntimeService,
  device: string,
  request: DraftRequest
): Promise<DraftReply> {
  const { worktreeId, proof, grant } = request
  const store = runtime.parts.host.requireStore()
  const directory = store.getProfileStorageDirectory()
  if (!directory) {
    throw new Error('ownership_unverifiable')
  }
  const folder = folderIdOfSelector(worktreeId)
  const folders = folder ? store.getFolderWorkspaces().filter((w) => w.id === folder) : []
  const instance = folder
    ? folders.length === 1
      ? folder
      : undefined
    : store.peekWorktreeMetaForHost(worktreeId, 'local')?.instanceId
  if (!instance && !grant) {
    return { tracked: false }
  }
  if (!instance || (request.instance && request.instance !== instance)) {
    throw new Error('ownership_unverifiable')
  }
  const target = cleanupTarget(worktreeId, 'local', instance, folders[0]?.folderPath)
  const leave = cleanupGate.admit(target)
  try {
    const holds = profileDraftHolds(directory)
    if (grant) {
      await holds.release(target, device, proof, grant)
      return { tracked: false }
    }
    if ((await holds.inspect(target)) === 'unknown') {
      return { tracked: false }
    }
    return { tracked: true, instance, grant: await holds.acquire(target, device, proof, 1) }
  } finally {
    leave()
  }
}
