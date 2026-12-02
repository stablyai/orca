import { useAppStore } from '@/store'
import { shouldAutoCreateInitialTerminal } from '@/lib/workspace/activation/initial-surface/initial-terminal'
import { hasSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'

/** Automatic default-surface creation; a waiting split chooser is the surface the user left. Recovery inventory keeps the plain count. */
export function shouldSeedDefaultSurface(
  worktreeId: string,
  renderableTabCount: number,
  hasPersistedTerminalState = false
): boolean {
  return (
    shouldAutoCreateInitialTerminal(renderableTabCount, hasPersistedTerminalState) &&
    !hasSplitLandingGroup(useAppStore.getState(), worktreeId)
  )
}

/** Off leaves a tabless workspace empty when the user opens it; creation and explicit launches still seed. */
export function emptyWorkspaceAutoOpensTab(): boolean {
  return useAppStore.getState().settings?.autoOpenTabInEmptyWorkspace !== false
}
