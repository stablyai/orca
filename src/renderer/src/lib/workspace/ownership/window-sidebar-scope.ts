import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type {
  ProjectWindowScope,
  ScopedRepoTarget,
  ScopedWorkspaceTarget
} from '../../../../../shared/sidebar-list/project-window-scope'
import {
  isNonFloatingWindowClaim,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef
} from '../../../../../shared/window-ownership/window-claims'
import {
  currentWindowKey,
  isProjectWindow,
  isSecondarySidebarWindow,
  isTabWindow
} from './window-ownership-identity'

/** Resolve the sidebar scope for project, workspace, and tab secondary windows from a live ownership snapshot. */
export function resolveWindowSidebarScope(
  snapshot: WindowOwnershipSnapshot,
  primaryClaim: WindowClaim | null,
  workspaceRef: WindowWorkspaceRef | null,
  windowClaims: readonly WindowClaim[] = []
): ProjectWindowScope | undefined {
  if (isProjectWindow()) {
    return primaryClaim?.kind === 'project'
      ? {
          kind: 'project',
          windowKey: currentWindowKey(),
          hostId: primaryClaim.hostId,
          repoId: primaryClaim.repoId,
          snapshot
        }
      : { kind: 'pending' }
  }
  const tab = isTabWindow()
  if (tab || isSecondarySidebarWindow()) {
    const workspaceKeys: string[] = []
    const workspaceTargets: ScopedWorkspaceTarget[] = []
    const seenWorkspaceTarget = new Set<string>()
    const repoTargets: ScopedRepoTarget[] = []
    const seenRepoTarget = new Set<string>()
    const botHomeIdentities: string[] = []
    const addTarget = (hostId: WindowWorkspaceRef['hostId'], workspaceKey: string): void => {
      if (!workspaceKeys.includes(workspaceKey)) {
        workspaceKeys.push(workspaceKey)
      }
      const wsTargetKey = `${hostId}|${workspaceKey}`
      if (!seenWorkspaceTarget.has(wsTargetKey)) {
        seenWorkspaceTarget.add(wsTargetKey)
        workspaceTargets.push({ hostId, workspaceKey })
      }
      if (!workspaceKey.includes('::')) {
        return
      }
      const repoId = getRepoIdFromWorktreeId(workspaceKey)
      if (!repoId) {
        return
      }
      const key = `${hostId}|${repoId}`
      if (!seenRepoTarget.has(key)) {
        seenRepoTarget.add(key)
        repoTargets.push({ hostId, repoId })
      }
    }
    if (!tab) {
      if (windowClaims.length === 0) {
        return { kind: 'pending' }
      }
      for (const claim of windowClaims) {
        if (claim.kind === 'workspace' && isNonFloatingWindowClaim(claim)) {
          addTarget(claim.hostId, claim.workspaceKey)
        } else if (claim.kind === 'bot') {
          botHomeIdentities.push(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey))
        }
      }
      // Bot-only sidebar window: no Projects section scope.
      if (workspaceTargets.length === 0) {
        return undefined
      }
    } else {
      if (!workspaceRef) {
        return { kind: 'pending' }
      }
      addTarget(workspaceRef.hostId, workspaceRef.workspaceKey)
    }
    const primaryTarget = workspaceTargets[0]
    if (!primaryTarget) {
      return { kind: 'pending' }
    }
    return {
      kind: tab ? 'tab' : 'workspace',
      windowKey: currentWindowKey(),
      hostId: primaryTarget.hostId,
      workspaceKey: primaryTarget.workspaceKey,
      workspaceKeys,
      workspaceTargets,
      repoId: repoTargets[0]?.repoId ?? null,
      repoTargets,
      ...(botHomeIdentities.length > 0 ? { botHomeIdentities } : {}),
      snapshot
    }
  }
  return undefined
}
