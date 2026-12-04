import type { AppState } from '@/store/types'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { projectGroupHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type {
  ArchiveHookApproval,
  ArchiveHookApprovalRequest
} from '../../../../shared/worktree/removal/archive-hook-decision'
import { readHookTrustSubject } from './ensure-hooks-confirmed'
import { approvalWithoutPrompt, isDesktopHookRepoTrusted } from './hook-script-confirmation'
import { hashOrcaHookScript } from './orca-hook-trust'
import { findHookRepo } from './hook-owner-resolution'

/** Answers for another client what this window's Delete would do with the archive hook, never prompting. */
export async function answerArchiveHookApproval(
  state: AppState,
  request: ArchiveHookApprovalRequest,
  options: { signal?: AbortSignal; inspectionToken?: string; prefetchedArchiveScript?: string } = {}
): Promise<ArchiveHookApproval> {
  if (options.signal?.aborted) {
    return { decision: 'undecided' }
  }
  const hostId = normalizeExecutionHostId(request.hostId)
  if (!hostId) {
    return { decision: 'undecided' }
  }
  let trustKey: string
  if ('folderWorkspaceId' in request) {
    const workspace = findFolderWorkspaceOwner(state, request.folderWorkspaceId, hostId)
    const group =
      workspace &&
      state.projectGroups.find(
        (entry) => entry.id === workspace.projectGroupId && getRepoExecutionHostId(entry) === hostId
      )
    const owner = group && projectGroupHookOwner(group)
    if (!owner) {
      return { decision: 'undecided' }
    }
    trustKey = owner.id
  } else {
    trustKey = getRepoIdFromWorktreeId(request.worktreeId)
    if (!findHookRepo(state, trustKey, hostId)) {
      return { decision: 'undecided' }
    }
  }
  let scriptContent: string
  if (options.prefetchedArchiveScript !== undefined) {
    // Local main pre-read already confirmed a shared script; check renderer trust in memory without another hook scan.
    if (isDesktopHookRepoTrusted(state, trustKey, 'workspace', 'archive', hostId)) {
      return { decision: 'run' }
    }
    scriptContent = options.prefetchedArchiveScript
  } else {
    const subject = await readHookTrustSubject(
      state,
      trustKey,
      'archive',
      hostId,
      undefined,
      undefined,
      'workspace',
      options
    )
    if (options.signal?.aborted || subject.kind === 'unreadable') {
      return { decision: 'undecided' }
    }
    if (subject.kind === 'run') {
      // Trust covers any script; otherwise pin "nothing needed approval" so the host refuses a script added since.
      return isDesktopHookRepoTrusted(state, trustKey, 'workspace', 'archive', hostId)
        ? { decision: 'run' }
        : { decision: 'run', approvedArchiveHash: await hashOrcaHookScript('') }
    }
    scriptContent = subject.scriptContent
  }
  const { approval } = await approvalWithoutPrompt(
    state,
    trustKey,
    'archive',
    scriptContent,
    hostId
  )
  if (options.signal?.aborted) {
    return { decision: 'undecided' }
  }
  if (approval) {
    return {
      decision: 'run',
      ...(approval.approvedContentHash ? { approvedArchiveHash: approval.approvedContentHash } : {})
    }
  }
  return { decision: 'needs-approval' }
}
