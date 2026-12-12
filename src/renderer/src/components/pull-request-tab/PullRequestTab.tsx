import React from 'react'
import { usePinnedChecksPanelHostTarget } from '@/lib/source-control/review/pull-request-tab'
import { ChecksPanelBody, useChecksPanelModel } from '../right-sidebar/checks-panel/ChecksPanel'

export function PullRequestTab({
  worktreeId,
  isVisible
}: {
  worktreeId: string
  isVisible: boolean
}): React.JSX.Element {
  const target = usePinnedChecksPanelHostTarget({ worktreeId, hostVisible: isVisible })
  const model = useChecksPanelModel(target)
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col">
        <ChecksPanelBody model={model} />
      </div>
    </div>
  )
}
