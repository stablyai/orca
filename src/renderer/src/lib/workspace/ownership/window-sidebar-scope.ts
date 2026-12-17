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
    return primaryClaim?.kind === 'project'
      ? {
          kind: 'project',
          windowKey: currentWindowKey(),
          hostId: primaryClaim.hostId,
          repoId: primaryClaim.repoId,
          // Every project the window holds (a whole group), primary first; claims are unique per window.
          repoTargets: windowClaims.flatMap((claim) =>
            claim.kind === 'project' ? [{ hostId: claim.hostId, repoId: claim.repoId }] : []
          ),
          snapshot
        }
      : { kind: 'pending' }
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
