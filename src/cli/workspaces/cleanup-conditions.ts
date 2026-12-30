import { z } from 'zod'
import { WORKTREE_GUARDED_CLEANUP_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  CleanupPreconditions,
  validCleanupRequest
} from '#shared/rpc-contract/workspaces/cleanup-preconditions'
import { RuntimeClientError } from '../runtime/connection/types'

const flagsByField = {
  expectInstance: 'expect-instance',
  expectRevision: 'expect-revision',
  expectHead: 'expect-head',
  expectUnpinned: 'expect-unpinned',
  requireNoLiveSessions: 'require-no-live-sessions',
  expectReleasedDispatch: 'expect-released-dispatch'
}

export function cleanupConditions(flags: ReadonlyMap<string, string | boolean>, method: string) {
  const entries = Object.entries(flagsByField).filter(([, flag]) => flags.has(flag))
  if (!entries.length) {
    return undefined
  }
  const preconditions = Object.fromEntries(entries.map(([field, flag]) => [field, flags.get(flag)]))
  if (
    !validCleanupRequest(method, {
      preconditions,
      force: flags.get('force'),
      deleteBranch: flags.get('delete-branch'),
      allowFailedArchiveHook: flags.get('allow-failed-archive-hook')
    })
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Invalid cleanup conditions. Check the target, expected values and conflicting flags.'
    )
  }
  return CleanupPreconditions.parse(preconditions)
}

export function requireCleanupCapability(raw: unknown, extra: readonly string[] = []): void {
  const status = z.object({ capabilities: z.array(z.string()) }).safeParse(raw)
  if (
    !status.success ||
    ![WORKTREE_GUARDED_CLEANUP_RUNTIME_CAPABILITY, ...extra].every((c) =>
      status.data.capabilities.includes(c)
    )
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update Orca on the target host to use guarded cleanup. Nothing was changed.'
    )
  }
}

export const separateCleanupSocketRefusal =
  'Guarded cleanup needs a direct connection to the target host. No request was sent.'
