import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  canUseRepoWideTrust,
  isOrcaHookRepoIdOnSeveralHosts,
  repoRequiresVersionedSetupTrust,
  type OrcaHookTrustKind
} from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import { findHookRepo } from './hook-owner-resolution'
import { reposForPairedHookTrustHost } from './remote-orca-hook-trust'

export type HookTrustContext = 'workspace' | 'vm' | 'automation'

export function usesVersionedHookTrust(
  state: Pick<AppState, 'repos'>,
  repoId: string,
  context: HookTrustContext,
  hostId?: ExecutionHostId,
  scriptKind?: OrcaHookTrustKind
): boolean {
  const trustRepos = reposForPairedHookTrustHost(state.repos, hostId)
  return (
    context === 'vm' ||
    isOrcaHookRepoIdOnSeveralHosts(trustRepos, repoId) ||
    (scriptKind === 'setup' && repoRequiresVersionedSetupTrust(trustRepos, repoId, 'setup'))
  )
}

export function sharedArchiveFolder(
  state: Pick<AppState, 'repos' | 'projectGroups'>,
  repoId: string,
  scriptKind: OrcaHookTrustKind | undefined,
  hostId: ExecutionHostId | undefined
): string | null {
  if (scriptKind !== 'archive') {
    return null
  }
  const owner = findHookRepo(state, repoId, hostId)
  return owner?.kind === 'folder' ? owner.path : null
}

export function isDesktopHookRepoTrusted(
  state: Pick<AppState, 'repos' | 'projectGroups' | 'trustedOrcaHooks'>,
  repoId: string,
  _context?: HookTrustContext,
  scriptKind?: OrcaHookTrustKind,
  _hostId?: ExecutionHostId
): boolean {
  return canUseRepoWideTrust(state.trustedOrcaHooks, state.repos, repoId, { scriptKind })
}
