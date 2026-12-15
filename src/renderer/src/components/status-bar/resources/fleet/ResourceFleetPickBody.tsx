import React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { ResourceTree } from '../popover/resource-usage-resource-tree'
import { RESOURCE_LIST_CLS } from '../popover/resource-usage-metrics'
import type { ResourceFleetPickView } from './use-resource-fleet-pick'

type TreeProps = Omit<React.ComponentProps<typeof ResourceTree>, 'repos'>

/** A picked fleet worker's workspaces, read through its coordinator, or why they are missing. */
export function ResourceFleetPickBody({
  view,
  tree
}: {
  view: Pick<ResourceFleetPickView, 'repos' | 'notice'>
  tree: TreeProps
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className={cn('min-h-8 flex-1', RESOURCE_LIST_CLS)} data-resource-fleet-pick-body="">
      {view.repos.length > 0 ? <ResourceTree repos={view.repos} {...tree} /> : null}
      {view.notice || view.repos.length === 0 ? (
        <p className="px-2 py-1.5 text-2xs text-muted-foreground">
          {view.notice ??
            t('resourceManager.noWorkspacesRunning', 'No workspaces or agents running')}
        </p>
      ) : null}
    </div>
  )
}
