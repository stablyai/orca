import React from 'react'
import { ChecksPanelBody, useChecksPanelModel } from '../right-sidebar/checks-panel/ChecksPanel'

export function PullRequestTab({
  worktreeId,
  isVisible
}: {
  worktreeId: string
  isVisible: boolean
}): React.JSX.Element {
  const model = useChecksPanelModel({ worktreeId, hostVisible: isVisible })
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col">
        <ChecksPanelBody model={model} />
      </div>
    </div>
  )
}
