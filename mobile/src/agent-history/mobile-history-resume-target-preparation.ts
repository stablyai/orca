import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { loadMobileResumeMetadata } from './mobile-agent-history-resume-metadata'
import { resolveMobileAiVaultSessionResumeTarget } from './agent-history-resume-target'
import { resolveMobileAiVaultResumePlatform } from './ai-vault-resume-launch'

/** Resolve terminal fallback only from the live owning-host catalog. */
export async function prepareMobileHistoryResumeTarget(args: {
  client: RpcClient
  session: AiVaultSession
  worktreeId: string
  /** Not in the workspace that owns the session's folder, when that is another one. */
  onlyThere?: boolean
  worktrees: readonly Worktree[]
  hostPlatform: NodeJS.Platform | null
  assertCurrentOwner: () => void
  unknownPlatformMessage: () => string
}) {
  const {
    settings,
    worktrees: freshWorktrees,
    ...catalog
  } = await loadMobileResumeMetadata(args.client)
  args.assertCurrentOwner()
  // Deleted workspaces cannot be selected after a successful catalog refresh.
  const worktrees = freshWorktrees ?? args.worktrees
  const target = resolveMobileAiVaultSessionResumeTarget({
    session: args.session,
    activeWorktreeId: args.worktreeId,
    worktrees: args.onlyThere
      ? worktrees.filter((worktree) => worktree.worktreeId === args.worktreeId)
      : worktrees,
    catalog,
    hostPlatform: args.hostPlatform
  })
  if (target.status !== 'ready') {
    return target
  }
  const platform = resolveMobileAiVaultResumePlatform(
    target.targetStatus,
    args.hostPlatform,
    target.workspacePath,
    target.terminalPlatform
  )
  return platform
    ? ({ status: 'ready', target, platform, settings } as const)
    : ({ status: 'blocked', message: args.unknownPlatformMessage() } as const)
}
