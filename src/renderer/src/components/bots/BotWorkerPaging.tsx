import React from 'react'
import { cn } from '@/lib/class-names'
import { findRepoOfWorktree } from '@/store/repos/repo-host-identity'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { Worktree } from '../../../../shared/worktree/types'
import { BotChatPaging } from './BotChatRowControls'

/** The workers' paging, starting under their names, which the badge and logo before them move. */
export function BotWorkerPaging({
  lines,
  ...paging
}: { lines: readonly Worktree[] } & Omit<
  React.ComponentProps<typeof BotChatPaging>,
  'className'
>): React.JSX.Element {
  const agentIcon = useAppStoreKey('botSidebarView', (view) => view.workerDisplay.agentIcon)
  const badges = useAppStoreFields(
    ['botSidebarView', 'repos'],
    ({ botSidebarView, repos }) =>
      botSidebarView.workerDisplay.projectBadge &&
      lines.some((line) => findRepoOfWorktree(repos, line) !== undefined)
  )
  return (
    <BotChatPaging
      {...paging}
      className={cn(
        'pr-2 pb-1',
        agentIcon ? 'pl-8.75' : 'pl-3.75',
        badges && (agentIcon ? 'pl-14.25' : 'pl-9.25')
      )}
    />
  )
}
