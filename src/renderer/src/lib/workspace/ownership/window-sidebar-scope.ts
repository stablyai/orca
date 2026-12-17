import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type {
  ProjectWindowScope,
  ScopedRepoTarget,
  ScopedWorkspaceTarget
} from '../../../../../shared/sidebar-list/project-window-scope'
import {
  isNonFloatingWindowClaim,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef
} from '../../../../../shared/window-ownership/window-claims'
import {
  currentWindowKey,
  isProjectWindow,
  isSingleWorkspaceWindow,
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
    if (primaryClaim?.kind !== 'project') {
      return { kind: 'pending' }
    }
    const repoTargets: ScopedRepoTarget[] = [
      { hostId: primaryClaim.hostId, repoId: primaryClaim.repoId }
    ]
    for (const claim of windowClaims) {
      if (
        claim.kind === 'project' &&
        !repoTargets.some((t) => t.hostId === claim.hostId && t.repoId === claim.repoId)
      ) {
        repoTargets.push({ hostId: claim.hostId, repoId: claim.repoId })
      }
    }
    return {
      kind: 'project',
      windowKey: currentWindowKey(),
      hostId: primaryClaim.hostId,
      repoId: primaryClaim.repoId,
      repoTargets,
      snapshot
    }
  }
  if (isSingleWorkspaceWindow()) {
    if (!workspaceRef) {
      return { kind: 'pending' }
    }
    const tab = isTabWindow()
    const workspaceKeys: string[] = []
    const workspaceTargets: ScopedWorkspaceTarget[] = []
    const seenWorkspaceTarget = new Set<string>()
    const repoTargets: ScopedRepoTarget[] = []
    const seenRepoTarget = new Set<string>()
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
    if (!tab && windowClaims.length > 0) {
      for (const claim of windowClaims) {
        if (claim.kind === 'workspace' && isNonFloatingWindowClaim(claim)) {
          addTarget(claim.hostId, claim.workspaceKey)
        }
      }
    }
    if (workspaceKeys.length === 0) {
      addTarget(workspaceRef.hostId, workspaceRef.workspaceKey)
    }
    return {
      kind: tab ? 'tab' : 'workspace',
      windowKey: currentWindowKey(),
      hostId: workspaceRef.hostId,
      workspaceKey: workspaceRef.workspaceKey,
      workspaceKeys,
      workspaceTargets,
      repoId: repoTargets[0]?.repoId ?? null,
      repoTargets,
      snapshot
    }
  }
  return undefined
}
