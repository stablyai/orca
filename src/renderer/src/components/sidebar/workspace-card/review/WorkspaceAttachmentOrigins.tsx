import React from 'react'
import { Terminal } from 'lucide-react'
import { useAppStore } from '@/store'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { resolveNotificationTabOwner } from '@/attention/notification-subject-owner'
import { terminalLayoutContainsLeaf } from '../../../../../../shared/workspace-session/workspace-session-pane-ownership'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { signalExplicitTerminalSelection } from '@/lib/workspace/activation/workspace-activation-signal'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceAttachment, Worktree } from '../../../../../../shared/worktree/types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { getWorkspaceAttachmentOriginKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-origins'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { projectedStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'

const EMPTY_TABS: Tab[] = []

function useReferenceTabs(workspace: Worktree): Tab[] {
  const tabs = useAppStoreEntry(
    'unifiedTabsByWorktree',
    workspace.id,
    (value) => value ?? EMPTY_TABS
  )
  const state = useAppStore.getState()
  return tabs.filter((tab) => {
    if (tab.contentType !== 'terminal' && tab.contentType !== 'agent-session') {
      return false
    }
    const owner = resolveNotificationTabOwner(state, tab)
    return owner !== null && owner.executionHostId === (workspace.hostId ?? 'local')
  })
}

function focusOrigin(workspace: Worktree, tab: Tab, paneKey: string | undefined): void {
  const state = useAppStore.getState()
  if (!state.setActiveWorktree(workspace.id, workspace.hostId)) {
    return
  }
  cancelPendingChatOpen()
  state.activateTab(tab.id, { worktreeId: workspace.id })
  if (tab.contentType === 'terminal') {
    signalExplicitTerminalSelection(workspace.id, tab.entityId)
  }
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (
    tab.contentType === 'terminal' &&
    pane &&
    pane.tabId === tab.entityId &&
    state.tabsByWorktree[workspace.id]?.some((entry) => entry.id === tab.entityId) &&
    terminalLayoutContainsLeaf(state.terminalLayoutsByTabId[tab.entityId]?.root, pane.leafId)
  ) {
    activateTabAndFocusPane(tab.entityId, pane.leafId)
  }
}

export function WorkspaceAttachmentOrigins({
  item,
  workspace,
  compact = false
}: {
  item: WorkspaceAttachment
  workspace: Worktree
  compact?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const names = useStructuredChatTabNames()
  const tabs = useReferenceTabs(workspace)
  const origins = item.origins?.filter((origin) => origin.kind === 'observed') ?? []
  if (!origins.length) {
    return null
  }
  return (
    <div
      className={compact ? 'flex shrink-0 items-center' : 'flex flex-wrap items-center gap-1 pl-5'}
    >
      {origins.map((origin) => {
        const tab = tabs.find(
          (candidate) =>
            candidate.id === origin.tabId &&
            (origin.hostId ?? 'local') === (workspace.hostId ?? 'local')
        )
        const label =
          (tab?.contentType === 'agent-session'
            ? projectedStructuredChatTabName(tab, names)
            : null) ||
          tab?.customLabel ||
          tab?.label ||
          origin.label ||
          origin.agent ||
          t('workspace.links.terminal', 'Terminal')
        const description = t('workspace.links.seenIn', 'Seen in {{label}}', { label })
        if (compact) {
          const unavailable = t('workspace.links.unavailableTab', 'Tab unavailable')
          return (
            <Tooltip key={getWorkspaceAttachmentOriginKey(origin)}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-4"
                  aria-disabled={!tab || undefined}
                  aria-label={tab ? description : `${description} · ${unavailable}`}
                  onKeyDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (tab) {
                      focusOrigin(workspace, tab, origin.paneKey)
                    }
                  }}
                >
                  <Terminal className="size-3 text-muted-foreground" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {tab ? description : `${description} · ${unavailable}`}
              </TooltipContent>
            </Tooltip>
          )
        }
        return tab ? (
          <Button
            key={getWorkspaceAttachmentOriginKey(origin)}
            type="button"
            variant="ghost"
            size="xs"
            title={origin.sessionId ? `${description} · ${origin.sessionId}` : description}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
                event.stopPropagation()
              }
            }}
            onClick={(event) => {
              event.stopPropagation()
              focusOrigin(workspace, tab, origin.paneKey)
            }}
          >
            {description}
          </Button>
        ) : (
          <span
            key={getWorkspaceAttachmentOriginKey(origin)}
            className="text-[11px] text-muted-foreground"
            title={origin.sessionId}
          >
            {description} · {t('workspace.links.unavailableTab', 'Tab unavailable')}
          </span>
        )
      })}
    </div>
  )
}
