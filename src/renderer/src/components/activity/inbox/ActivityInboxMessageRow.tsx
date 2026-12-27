// What an agent wrote for its owner, in full. It stays until the owner clears it.
import React from 'react'
import { CircleHelp, StickyNote } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { activityThreadRowCopy } from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { ActivityInboxRow } from './ActivityInboxRow'
import { useActivityInboxRowControls } from './ActivityInboxRowControls'
import { ThreadAgentMark, ThreadProjectMark } from './ActivityInboxThreadMarks'
import { openOwnerMessageAgent } from './open-owner-message-agent'
import type { MessageEntry } from './activity-inbox-message-entries'
import { ActivityInboxMessageBody } from './ActivityInboxMessageBody'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useOwnerMessagePlace } from './owner-message-place'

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
  const { message, thread, host } = entry
  const t = useTranslate()
  const controls = useActivityInboxRowControls(entry)
  const copy = thread ? activityThreadRowCopy(thread, t) : null
  const { workspace, repo } = useOwnerMessagePlace(message.worktreeId, host.hostId)
  // Another computer's message names it; a paired web window shows its server's alone.
  const computer = isPairedWebClientWindow() ? null : host.name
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
      title={
        copy?.taskTitle ?? workspace?.displayName ?? t('activityInbox.messageFromAgent', 'Agent')
      }
      timestamp={message.createdAt}
      line={message.title}
      lineInFull
      contextIcon={<Icon className="size-3" aria-hidden />}
      context={[kind, copy?.workspaceLabel ?? repo?.displayName, computer]
        .filter(Boolean)
        .join(' · ')}
      contextEnd={thread ? <ThreadAgentMark thread={thread} /> : undefined}
      detail={
        message.body ? (
          <ActivityInboxMessageBody
            text={message.body}
            worktreeId={message.worktreeId}
            hostId={host.hostId}
          />
        ) : undefined
      }
      selected={selected}
      onOpen={() => {
        onOpened(entry)
        if (thread) {
          onOpenThread(thread)
        } else {
          openOwnerMessageAgent(message, host.hostId)
        }
      }}
    />
  )
}
