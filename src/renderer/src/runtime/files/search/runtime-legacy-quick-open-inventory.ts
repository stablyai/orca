import { decodeLegacyQuickOpenInventory } from './runtime-legacy-inventory-budget'
import { quickOpenRecentCandidateSet } from '../../../../../shared/quick-open/quick-open-recent-candidates'
import { quickOpenCandidateMatcher } from '../../../../../shared/quick-open/quick-open-listing-path-filter'
import { worktreeHostFoldsUnicodeSpellings } from '../../hosts/platform/worktree-host-folds-unicode-spellings'
import {
  buildExcludePathPrefixes,
  shouldExcludeQuickOpenRelPath
} from '../../../../../shared/quick-open/quick-open-filter'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type EnvironmentTarget = Extract<RuntimeClientTarget, { kind: 'environment' }>

/** For hosts that can't check candidates themselves: lists the workspace and checks here. */
export async function validateLegacyQuickOpenRecentCandidates(args: {
  target: EnvironmentTarget
  worktreeId: string
  worktreePath: string | null | undefined
  excludePaths: string[] | undefined
  candidatePaths: string[]
  signal?: AbortSignal
}): Promise<string[]> {
  const result = decodeLegacyQuickOpenInventory(
    await callRuntimeRpc<unknown>(
      args.target,
      'files.list',
      { worktree: toRuntimeWorktreeSelector(args.worktreeId) },
      { timeoutMs: 15_000, signal: args.signal }
    )
  )
  if (result.truncated) {
    throw new Error('Update the remote host to check recent files beyond its inventory limit.')
  }
  const isCandidate = quickOpenCandidateMatcher(
    quickOpenRecentCandidateSet(args.candidatePaths),
    // The files live on the workspace's host, which is an SSH target when the server reaches one.
    {
      foldsUnicodeSpellings: worktreeHostFoldsUnicodeSpellings(
        args.worktreeId,
        args.worktreePath ?? null
      )
    }
  )
  const excluded = buildExcludePathPrefixes(args.worktreePath ?? result.rootPath, args.excludePaths)
  return result.files
    .filter(
      (entry) =>
        isCandidate(entry.relativePath) &&
        !shouldExcludeQuickOpenRelPath(entry.relativePath, excluded)
    )
    .map((entry) => entry.relativePath)
}
