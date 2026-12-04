import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { scopeHooksToRepoKind } from '../../shared/folder-workspaces/folder-workspace-hooks'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { OrcaHooks } from '../../shared/workspace-setup/orca-yaml-hook-types'
import { ARCHIVE_HOOK_CHANGED_CODE } from '../../shared/worktree/removal/archive-hook-decision'
import { hashOrcaHookTrustContent } from './created-worktree-setup-trust'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'
import { readApprovalWorkspaceHookText, readWorkspaceHookText } from './workspace-hook-inspection'

export function archiveUsesLocalSettings(repo: WorkspaceHookOwner): boolean {
  const localArchive = repo.hookSettings?.scripts.archive?.trim()
  return (
    resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
      hasLocalScript: Boolean(localArchive)
    }) === 'local-only'
  )
}

/** As the desktop's archive prompt: only a shared orca.yaml script needs trust; null means none does. */
export function archiveTrust(
  repo: WorkspaceHookOwner,
  sharedHooks: OrcaHooks | null
): { contentHash: string; scriptContent: string; sharedFolder?: string } | null {
  const sharedArchive = sharedHooks?.scripts.archive?.trim()
  if (!sharedArchive || archiveUsesLocalSettings(repo)) {
    return null
  }
  const trust = {
    contentHash: hashOrcaHookTrustContent(sharedArchive),
    scriptContent: sharedArchive
  }
  // Clients ask for a folder's archive on its own: it runs in the folder every workspace shares.
  return isFolderRepo(repo) ? { ...trust, sharedFolder: repo.path } : trust
}

export class ArchiveHookChangedError extends Error {
  readonly code = ARCHIVE_HOOK_CHANGED_CODE
  constructor(path: string) {
    super(
      `The orca.yaml archive hook in ${path} changed after it was approved. Nothing was deleted. Approve it in Orca, or pass --archive run or --archive skip.`
    )
  }
}

/** Only a missing file proves that there is no config to inspect. */
export async function readOrcaYamlHooks(
  repoPath: string,
  signal?: AbortSignal
): Promise<OrcaHooks | null> {
  try {
    return parseOrcaYaml(await readWorkspaceHookText(repoPath, signal))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** Bounded, identity-coalesced version of readOrcaYamlHooks for archive-hook approval pre-checks. */
export async function readApprovalOrcaYamlHooks(
  repoPath: string,
  signal?: AbortSignal
): Promise<OrcaHooks | null> {
  try {
    return parseOrcaYaml(await readApprovalWorkspaceHookText(repoPath, signal))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** Hash of the script that needs trust, or of '' when none does, so an added script is caught too. */
export function archiveTrustHash(owner: WorkspaceHookOwner, yamlHooks: OrcaHooks | null): string {
  const trust = archiveTrust(owner, scopeHooksToRepoKind(owner, yamlHooks))
  return trust?.contentHash ?? hashOrcaHookTrustContent('')
}

/**
 * Reads orca.yaml once for a removal. A pinned approval is checked against that same read, which
 * the caller then runs, so a script changed while the delete waited in a queue is refused.
 */
export async function loadArchiveHooksForRemoval(
  owner: WorkspaceHookOwner,
  request: { runHooks?: boolean; approvedArchiveHash?: string },
  signal?: AbortSignal
): Promise<{ hooks: OrcaHooks | null; sharedDirectories: readonly string[] }> {
  const checksPin =
    request.runHooks === true &&
    request.approvedArchiveHash !== undefined &&
    // Only the host holding the files can read them; executionHostId decides local routing even with a stale connectionId.
    getRepoExecutionHostId(owner) === LOCAL_EXECUTION_HOST_ID
  const yamlHooks = await readOrcaYamlHooks(owner.path, signal).catch(() => {
    signal?.throwIfAborted()
    if (checksPin && !archiveUsesLocalSettings(owner)) {
      throw new ArchiveHookChangedError(owner.path)
    }
    // Explicit removal has always tolerated unreadable shared config.
    return null
  })
  if (checksPin && archiveTrustHash(owner, yamlHooks) !== request.approvedArchiveHash) {
    throw new ArchiveHookChangedError(owner.path)
  }
  return {
    hooks: getEffectiveHooksFromConfig(owner, yamlHooks),
    sharedDirectories: yamlHooks?.worktree?.sharedDirectories ?? []
  }
}
