import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { translateHostDisplayLabel } from '../../../../runtime/hosts/display/execution-host-label'
import type { useSidebarHostScopeOptions } from '../../worktree-list/controls/use-sidebar-host-scope-options'

export function useDeleteWorktreeHostLabels(
  hostOptions: ReturnType<typeof useSidebarHostScopeOptions>['hostOptions']
): ReadonlyMap<ExecutionHostId, string> {
  const t = useTranslate()
  return useMemo(
    () => new Map(hostOptions.map((host) => [host.id, translateHostDisplayLabel(host, t)])),
    [hostOptions, t]
  )
}
