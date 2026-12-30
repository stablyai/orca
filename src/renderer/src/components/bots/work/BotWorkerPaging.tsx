import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { findRepoOfWorktree } from '@/store/repos/repo-host-identity'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  botSidebarWorkerPagingLabel,
  type BotSidebarChatView
} from '../../../../../shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '../../../../../shared/worktree/types'
import { BotChatPaging } from '../chat-tree/BotChatRowControls'

/** The workers' paging, starting under their names, which the badge and logo before them move. */
export function BotWorkerPaging({
  lines,
  paging,
  steps,
  onStep
}: {
  lines: readonly Worktree[]
  paging: BotSidebarChatView<Worktree>['paging']
  steps: number
  onStep: (steps: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const indent = useAppStoreFields(['botSidebarView', 'repos'], ({ botSidebarView, repos }) => {
    const { projectBadge, agentIcon } = botSidebarView.workerDisplay
    if (projectBadge && lines.some((line) => findRepoOfWorktree(repos, line))) {
      return agentIcon ? 'pl-14.25' : 'pl-9.25'
    }
    return agentIcon ? 'pl-8.75' : 'pl-3.75'
  })
  const label = paging && botSidebarWorkerPagingLabel(t, paging)
  return (
    <BotChatPaging
      more={label ? [{ label, onClick: () => onStep(steps + 1) }] : []}
      onFewer={steps > 0 ? () => onStep(0) : null}
      className={cn('pr-2 pb-1', indent)}
    />
  )
}
