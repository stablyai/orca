import { useMemo } from 'react'
import { buildWorktreeNavigationActions } from '../agent-history/worktree-navigation-actions'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { MobileSessionActiveContentController } from './mobile-session-active-content-controller'

/** Opens the workspace's agent history to hand work to another agent; undefined where the host can't. */
export function useOpenAgentHandoff(
  controller: MobileSessionActiveContentController
): (() => void) | undefined {
  const { router, hostId, worktreeId, isFloatingWorkspaceRoute } = controller.route
  const { worktreeName } = controller.workspace
  const { hostCapabilities } = controller.connection
  const executionHost = useWorkspaceExecutionHost()
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return useMemo(
    () =>
      !isFloatingWorkspaceRoute
        ? buildWorktreeNavigationActions({
            hostId,
            worktreeId,
            worktreeName: worktreeName || '',
            executionHost,
            hostCapabilities,
            navigate: (target) => router.push(target),
            onDone: () => {},
            t,
            colors
          }).find(({ id }) => id === 'handoffAgentSession')?.onPress
        : undefined,
    [
      isFloatingWorkspaceRoute,
      hostId,
      worktreeId,
      worktreeName,
      executionHost,
      hostCapabilities,
      router,
      t,
      colors
    ]
  )
}
