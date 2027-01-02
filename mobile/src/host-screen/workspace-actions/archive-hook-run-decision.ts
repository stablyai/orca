import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { projectGroupHookTrustKey } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { isFolderWorkspaceInstanceId } from '#shared/worktree/id'
import type { OrcaHookTrustPrompt } from '../../components/hook-trust/OrcaHookTrustDrawer'
import { newWorkspaceUiStateRead } from '../../new-workspace/creation/runtime/new-workspace-operations'
import {
  isOrcaHookTrusted,
  usesVersionedOrcaHookTrust,
  wasOrcaHookPreviouslyApproved
} from '../../new-workspace/creation/setup-hook-trust'
import { hostRepoId } from '../../tasks/repositories/twin-repo-ids'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { worktreeArchiveHookTrustRead } from '../host-screen-operations'
import type { RowClients } from './use-host-worktree-delete'

type ArchiveHookDecision =
  /** `unreachable`: a read got no reply, so whether a script must run first is unknown. */
  | { kind: 'skip' | 'unreachable' }
  /** The hash is the approved version; whole-project trust and a project without a script have none. */
  | { kind: 'run'; approvedArchiveHash?: string }
  | {
      kind: 'ask'
      prompt: OrcaHookTrustPrompt
      trust: PersistedTrustedOrcaHooks
      repos: readonly { id: string }[] | null
    }

const READ_OPTIONS = { failWhenDisconnected: true } as const

// Host refusals are replies; a request that throws or rejects got none.
async function replyOrNull(send: () => Promise<RpcResponse>): Promise<RpcResponse | null> {
  try {
    return await send()
  } catch {
    return null
  }
}

// Desktop's ensureHooksConfirmed('archive'): a script that cannot be inspected or checked against trust does not run.
export async function decideArchiveHookRun(
  args: RowClients & {
    repos: readonly { id: string }[] | null
    item: Worktree
    approvedArchiveHash?: string
  }
): Promise<ArchiveHookDecision> {
  const { repoId } = args.item
  const groupId = projectGroupIdFromRepoId(repoId)
  // Project-group hooks share desktop's host-scoped trust key so approvals match across clients.
  const trustRepoId = groupId
    ? projectGroupHookTrustKey({ id: groupId, executionHostId: args.item.hostId })
    : repoId
  try {
    const hooksReply = await replyOrNull(() =>
      worktreeArchiveHookTrustRead.request(args.rowClient, { repo: `id:${repoId}` }, READ_OPTIONS)
    )
    if (!hooksReply) {
      return { kind: 'unreachable' }
    }
    const hooks = worktreeArchiveHookTrustRead.interpret(hooksReply)
    if (!hooks.accepted || hooks.value === undefined) {
      return { kind: 'skip' }
    }
    const archiveTrust = hooks.value
    if (archiveTrust === null) {
      return { kind: 'run' }
    }
    if (archiveTrust.contentHash === args.approvedArchiveHash) {
      return { kind: 'run', approvedArchiveHash: archiveTrust.contentHash }
    }
    // Trust lives on the paired desktop, whichever host owns the workspace.
    const uiReply = await replyOrNull(() =>
      newWorkspaceUiStateRead.request(args.desktopClient, undefined, READ_OPTIONS)
    )
    if (!uiReply) {
      return { kind: 'unreachable' }
    }
    const ui = newWorkspaceUiStateRead.interpret(uiReply)
    if (!ui.accepted) {
      return { kind: 'skip' }
    }
    const trust = ui.value?.trustedOrcaHooks ?? {}
    const { sharedFolder } = archiveTrust
    // Folder workspaces share their project's folder; hosts too old to name it still mark the row.
    const sharedFolderArchive =
      sharedFolder !== undefined ||
      groupId !== null ||
      isFolderWorkspaceInstanceId(args.item.worktreeId)
    if (
      isOrcaHookTrusted(trust, args.repos, trustRepoId, 'archive', archiveTrust.contentHash, {
        sharedFolderArchive
      })
    ) {
      const wholeProject =
        !usesVersionedOrcaHookTrust(args.repos, trustRepoId) && trust[hostRepoId(trustRepoId)]?.all
      return wholeProject
        ? { kind: 'run' }
        : { kind: 'run', approvedArchiveHash: archiveTrust.contentHash }
    }
    return {
      kind: 'ask',
      trust,
      repos: args.repos,
      prompt: {
        kind: 'archive',
        repoId: trustRepoId,
        repoName: args.item.repo,
        scriptContent: archiveTrust.scriptContent,
        contentHash: archiveTrust.contentHash,
        changed: args.approvedArchiveHash !== undefined,
        previouslyApproved: wasOrcaHookPreviouslyApproved(trust, trustRepoId, 'archive'),
        versionOnly: usesVersionedOrcaHookTrust(args.repos, trustRepoId),
        ...(sharedFolderArchive ? { sharedFolder: sharedFolder ?? null } : {})
      }
    }
  } catch {
    return { kind: 'skip' }
  }
}
