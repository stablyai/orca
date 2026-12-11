import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronRight, MoreHorizontal, Plus } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { WorktreeCardStatusPill } from '@/components/sidebar/workspace-card/slots/WorktreeCardSlot'
import type {
  AssistantChatRow,
  AssistantRecord
} from '../../../../shared/assistants/assistant-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { newAssistantChat, openAssistantChat, unpinAssistant } from './assistant-actions'

const NEEDS_YOU = { kind: 'needs', count: 1 } as const
// Read only, for this workspace's tab labels.
const SEAM_UNIFIED_TAB_FIELDS = ['unifiedTabsByWorktree'] as const

/** One pinned agent: its name, whether it needs you, and its chats when unfolded. */
export function AssistantRow({ assistant }: { assistant: AssistantRecord }): React.JSX.Element {
  const t = useTranslate()
  const workspaceId = folderWorkspaceKey(assistant.folderWorkspaceId)
  const status = useWorktreeActivityStatus(workspaceId)
  // Chat tabs live in the unified tabs, and their labels follow chat names, so a new tab or a
  // rename refreshes the list.
  const tabTitles = useAppStoreKey(SEAM_UNIFIED_TAB_FIELDS[0], (tabsByWorktree) =>
    (tabsByWorktree[workspaceId] ?? []).map((tab) => tab.label).join('\n')
  )
  // Any chat's turn starting or ending, which the combined status misses while another one runs.
  const agentRevision = useAppStoreKey('agentStatusByPaneKey', (statuses) =>
    statuses.projection.revision(workspaceId)
  )
  // The folder tells apart the same agent pinned twice.
  const folder = useAppStoreKey(
    'folderWorkspaces',
    (folders) => folders.find((entry) => entry.id === assistant.folderWorkspaceId)?.name
  )
  const [open, setOpen] = useState(false)
  // A chat renamed through its agent keeps its tab label; its shown name comes from the naming feed.
  const chatNames = useStructuredChatTabNames()
  const namesHere = useMemo(
    () =>
      [...chatNames]
        .filter(([tab]) => tab.worktreeId === workspaceId)
        .map(([tab, name]) => `${tab.id}:${name.savedName ?? ''}`)
        .join('\n'),
    [chatNames, workspaceId]
  )
  // Null until the first read answers, so a pending read never shows as no chats.
  const [chats, setChats] = useState<AssistantChatRow[] | null>(null)
  // Kept apart from the rows, so a failed refresh still lists the chats it read before.
  const [failed, setFailed] = useState(false)
  const agentLabel = getAgentLabel(assistant.agent)
  const label = folder ? `${agentLabel} (${folder})` : agentLabel

  const reload = useCallback(() => {
    void window.api.assistants
      .chats({ id: assistant.id })
      .then((rows) => {
        setChats(rows)
        setFailed(false)
      })
      .catch(() => setFailed(true))
  }, [assistant.id])
  // A new turn or tab changes the list, so it is read again only then and while unfolded.
  useEffect(() => {
    if (open) {
      reload()
    }
  }, [open, reload, status, tabTitles, agentRevision, namesHere])

  return (
    <div data-assistant-row={assistant.id}>
      <div className="group/assistant flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 hover:bg-worktree-sidebar-accent">
        <button
          type="button"
          aria-expanded={open}
          aria-label={t('assistants.toggleChats', 'Show {{name}} chats', { name: label })}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm"
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronRight
            className={cn('size-3 shrink-0 text-muted-foreground', open && 'rotate-90')}
          />
          <AgentIcon agent={assistant.agent} size={14} />
          <span className="truncate">{agentLabel}</span>
          {folder ? <span className="truncate text-xs text-muted-foreground">{folder}</span> : null}
        </button>
        {status === 'permission' ? <WorktreeCardStatusPill signal={NEEDS_YOU} /> : null}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('assistants.newChat', 'New chat with {{name}}', { name: label })}
          onClick={() => newAssistantChat(assistant)}
        >
          <Plus className="size-3.5" />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('assistants.actions', '{{name}} actions', { name: label })}
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void unpinAssistant(assistant)}>
              {t('assistants.unpin', 'Remove from sidebar')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open ? (
        <div className="ml-6 flex flex-col">
          {chats === null && !failed ? (
            <span className="px-2 py-1 text-xs text-muted-foreground">
              {t('assistants.loadingChats', 'Loading chats…')}
            </span>
          ) : chats?.length === 0 && !failed ? (
            <span className="px-2 py-1 text-xs text-muted-foreground">
              {t('assistants.noChats', 'No chats yet')}
            </span>
          ) : (
            (chats ?? []).map((chat) => (
              <button
                key={chat.sessionId}
                type="button"
                className={cn(
                  'h-6 truncate rounded-md px-2 text-left text-xs hover:bg-worktree-sidebar-accent',
                  !chat.open && 'text-muted-foreground'
                )}
                onClick={() => void openAssistantChat(assistant, chat.sessionId)}
              >
                {chat.title ?? chat.lastAsked ?? t('assistants.untitledChat', 'New chat')}
              </button>
            ))
          )}
          {failed ? (
            <button
              type="button"
              className="px-2 py-1 text-left text-xs text-muted-foreground hover:text-foreground"
              onClick={reload}
            >
              {t('assistants.chatsFailed', "Couldn't load chats. Retry")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
