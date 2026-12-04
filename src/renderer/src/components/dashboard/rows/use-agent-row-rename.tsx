import React, { useCallback, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { Input } from '@/components/ui/input'
import { isBotChatTab } from '@/components/bots/bot-workspace'
import { useSortableTabRename } from '@/components/tab-bar/terminal-tabs/use-sortable-tab-rename'
import { structuredChatTabById } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'
import type { AppState } from '@/store/types'
import { agentRowOwnsTabName } from './use-agent-row-conversation-name'
import type { DashboardAgentRow } from './dashboard-agent-row'

function agentRowTabIsRenamable(state: AppState, agent: DashboardAgentRow): boolean {
  if (!agentRowOwnsTabName(agent)) {
    return false
  }
  const { id, worktreeId } = agent.tab
  const chat = structuredChatTabById(state.unifiedTabsByWorktree, worktreeId, id)
  if (chat) {
    return !isBotChatTab(chat, state)
  }
  // A row can outlive its tab; there is then nothing to name.
  return state.tabsByWorktree[worktreeId]?.some((tab) => tab.id === id) === true
}

function stopRowEvent(event: React.SyntheticEvent): void {
  event.stopPropagation()
}

/** Double-click rename for an agent row: names the row's tab, exactly as renaming the tab does. */
export function useAgentRowRename(
  agent: DashboardAgentRow,
  shownName: string,
  locked: boolean
): { open: (event: React.MouseEvent) => void; field: React.JSX.Element | null } {
  const t = useTranslate()
  const openedNameRef = useRef('')
  const saveName = useCallback((tabId: string, name: string | null) => {
    // An untouched field keeps the automatic name automatic.
    if ((name ?? '') !== openedNameRef.current) {
      useAppStore.getState().setTabCustomTitle(tabId, name)
    }
  }, [])
  const rename = useSortableTabRename({
    tabId: agent.tab.id,
    title: shownName,
    onSetCustomTitle: saveName,
    answersRenameRequests: false
  })
  const { handleRenameOpen, commitRename, cancelRename } = rename

  const open = useCallback(
    (event: React.MouseEvent) => {
      if (locked || !agentRowTabIsRenamable(useAppStore.getState(), agent)) {
        return
      }
      event.stopPropagation()
      openedNameRef.current = shownName.trim()
      handleRenameOpen()
    },
    [agent, handleRenameOpen, locked, shownName]
  )

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      event.stopPropagation()
      // Composition Enter confirms an IME candidate; rename requires a later non-composition Enter.
      if (isImeCompositionKeyDown(event)) {
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        commitRename()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        cancelRename()
      }
    },
    [cancelRename, commitRename]
  )

  const field = rename.isEditing ? (
    <span className="flex min-w-[60%] flex-1 text-[11px] text-foreground">
      <Input
        ref={rename.setRenameInputElement}
        surface="inline"
        value={rename.renameValue}
        style={{ font: 'inherit' }}
        spellCheck={false}
        aria-label={t('components.dashboard.agentRowRename.label', 'Rename session')}
        data-agent-row-rename-input="true"
        onChange={(event) => rename.setRenameValue(event.target.value)}
        onBlur={commitRename}
        onKeyDown={onKeyDown}
        onClick={stopRowEvent}
        onDoubleClick={stopRowEvent}
        onMouseDown={stopRowEvent}
        onPointerDown={stopRowEvent}
      />
    </span>
  ) : null

  return { open, field }
}
