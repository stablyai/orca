// What an agent wrote for its owner, in full. It stays until the owner clears it.
import React from 'react'
import { CircleHelp, StickyNote } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { BotItemClampedText } from '@/components/bots/items/comments/BotItemClampedText'
import { activityThreadRowCopy } from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { ActivityInboxRow } from './ActivityInboxRow'
import { useActivityInboxRowControls } from './ActivityInboxRowControls'
import { ThreadAgentMark, ThreadProjectMark } from './ActivityInboxThreadMarks'
import type { MessageEntry } from './activity-inbox-message-entries'

export function ActivityInboxMessageRow({
  entry,
  isFirst,
  selected,
  onOpened,
  onOpenThread
}: {
  entry: MessageEntry
  isFirst: boolean
  selected: boolean
  onOpened: (entry: MessageEntry) => void
  onOpenThread: (thread: AgentPaneThread) => void
}): React.JSX.Element {
  const { message, thread } = entry
  const t = useTranslate()
  const controls = useActivityInboxRowControls(entry)
  const copy = thread ? activityThreadRowCopy(thread, t) : null
  const workspace = useWorktreeById(message.worktreeId)
  const question = message.kind === 'question'
  const Icon = question ? CircleHelp : StickyNote
  const kind = question
    ? t('activityInbox.messageQuestion', 'Question')
    : t('activityInbox.messageNote', 'Note')
  return (
    <ActivityInboxRow
      rowKey={entry.key}
      isFirst={isFirst}
      {...controls}
      avatar={
        thread ? (
          <ThreadProjectMark thread={thread} />
        ) : (
          <Icon className="size-3.5 text-muted-foreground" aria-hidden />
        )
      }
      title={copy?.taskTitle ?? t('activityInbox.messageFromAgent', 'Agent')}
      timestamp={message.createdAt}
      line={message.title}
      lineInFull
      contextIcon={<Icon className="size-3" aria-hidden />}
      context={[kind, copy?.workspaceLabel ?? workspace?.displayName].filter(Boolean).join(' · ')}
      contextEnd={thread ? <ThreadAgentMark thread={thread} /> : undefined}
      detail={
        message.body ? (
          <BotItemClampedText text={message.body} clampClassName="max-h-60" clampLines={12} />
        ) : undefined
      }
      selected={selected}
      onOpen={() => {
        onOpened(entry)
        if (thread) {
          onOpenThread(thread)
        } else if (message.worktreeId) {
          // Its pane is closed: its workspace is the nearest place left.
          activateAndRevealWorkspace(message.worktreeId)
        }
      }}
    />
  )
}
