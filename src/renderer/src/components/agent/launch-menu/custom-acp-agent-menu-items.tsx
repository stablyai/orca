// New-tab menu rows for the custom ACP agents the workspace's host defines; they open only chats.

import React, { useCallback, useMemo } from 'react'
import { Bot } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { customAcpDefaultAgentForWorktree } from '@/lib/agent-session/launch/shortcuts/custom-acp-default-agent'
import { useTranslate } from '@/i18n/use-translate'
import { captureNativeChatComposerFocusIntent } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { launchCustomAcpAgentChat } from '@/lib/agent-session/launch/new-tab/launch-custom-acp-agent-chat'
import type { CustomAcpAgentMenuRow } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import type { TabCreateMenuOption } from '@/components/tab-bar/create-menu/tab-create-menu-options'

export type CustomAcpAgentLaunchTarget = {
  worktreeId: string
  groupId: string
  /** A chat opened at once: its composer takes the focus the menu gives back. */
  onFocusChat?: (tabId: string) => void
}

function useCustomAcpAgentMenuLaunch(
  { worktreeId, groupId, onFocusChat }: CustomAcpAgentLaunchTarget,
  disabled: boolean
): (row: CustomAcpAgentMenuRow) => boolean {
  return useCallback(
    (row: CustomAcpAgentMenuRow) => {
      if (disabled || row.missing) {
        return false
      }
      const result = launchCustomAcpAgentChat({
        agent: row.agent,
        worktreeId,
        groupId,
        executionHostId: row.executionHostId,
        focusIntent: captureNativeChatComposerFocusIntent()
      })
      if (!result || 'refused' in result) {
        return false
      }
      if (result.surface.kind === 'local-chat') {
        onFocusChat?.(result.surface.tabId)
      }
      return true
    },
    [worktreeId, groupId, onFocusChat, disabled]
  )
}

/** The + menu's searchable options with the custom agents' rows, which a typed query shows in
 *  place of the static rows, and a select handler that opens those chats itself. */
export function useCustomAcpAgentSearchOptions(
  menuOptions: TabCreateMenuOption[],
  onSelectMenuOption: (option: TabCreateMenuOption) => void,
  rows: readonly CustomAcpAgentMenuRow[] | undefined,
  target: CustomAcpAgentLaunchTarget
): {
  menuOptions: TabCreateMenuOption[]
  onSelectMenuOption: (option: TabCreateMenuOption) => void
} {
  const t = useTranslate()
  const launch = useCustomAcpAgentMenuLaunch(target, false)
  const acp = t('agentMenu.customAcpAgent.badge', 'ACP')
  const options = useMemo(
    () => [
      ...menuOptions,
      ...(rows ?? []).flatMap((row): TabCreateMenuOption[] =>
        row.missing
          ? []
          : [
              {
                id: `custom-acp-agent:${row.agent}`,
                kind: 'new-custom-acp-agent',
                label: row.label,
                keywords: [row.label, acp],
                customAcpAgent: row
              }
            ]
      )
    ],
    [acp, menuOptions, rows]
  )
  return {
    menuOptions: rows?.length ? options : menuOptions,
    onSelectMenuOption: (option) => {
      if (option.customAcpAgent) {
        launch(option.customAcpAgent)
        return
      }
      onSelectMenuOption(option)
    }
  }
}

export function CustomAcpAgentMenuItems({
  rows,
  disabled,
  target
}: {
  rows: readonly CustomAcpAgentMenuRow[]
  disabled: boolean
  target: CustomAcpAgentLaunchTarget
}): React.JSX.Element {
  const t = useTranslate()
  const launch = useCustomAcpAgentMenuLaunch(target, disabled)
  // New Agent's shortcut opens the default, so its row shows the chord as a built-in default does.
  const defaultId = useAppStoreFields(
    workspaceOwnerKeys,
    (state) => customAcpDefaultAgentForWorktree(state, target.worktreeId)?.id ?? null
  )
  const newAgentShortcut = useOptionalShortcutLabel('tab.newAgent')
  return (
    <>
      <DropdownMenuSeparator />
      {rows.map((row) => (
        <DropdownMenuItem
          key={row.agent}
          variant="launch"
          disabled={disabled || row.missing === true}
          onSelect={(event) => {
            if (!launch(row)) {
              event.preventDefault()
            }
          }}
          title={t('agentMenu.customAcpAgent.title', 'Open a {{value0}} chat', {
            value0: row.label
          })}
        >
          <Bot size={14} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{row.label}</span>
          <span className="text-xs text-muted-foreground">
            {row.missing
              ? t('agentMenu.customAcpAgent.missing', 'Command not found')
              : t('agentMenu.customAcpAgent.badge', 'ACP')}
          </span>
          {newAgentShortcut !== null && row.agent === defaultId ? (
            <DropdownMenuShortcut>{newAgentShortcut}</DropdownMenuShortcut>
          ) : null}
        </DropdownMenuItem>
      ))}
    </>
  )
}
