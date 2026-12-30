import { useEffect, useMemo, useState } from 'react'
import { createNativeChatTabOwnerSelector } from '@/lib/agent-session/tab-identity/native-chat-tab-owner'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatPickerMostUsed } from '#shared/native-chat/input/composer/native-chat-picker-top-section'
import { nativeChatPickerTopLimit } from '#shared/native-chat/settings/native-chat-appearance-settings'
import {
  latestNativeChatPickerUses,
  refreshNativeChatPickerUses
} from './native-chat-picker-uses-client'

/** What an open `/` or `$` menu ranks its Top section with; undefined while closed or switched off. */
export function useNativeChatPickerMostUsed(args: {
  menuTriggered: boolean
  terminalTabId: string
  launchWorktreeId: string | undefined
  launchRepoId: string | undefined
  canUse: NativeChatPickerMostUsed['canUse']
}): NativeChatPickerMostUsed | undefined {
  const { menuTriggered, terminalTabId, launchWorktreeId, launchRepoId, canUse } = args
  const limit = useAppStoreKey('settings', nativeChatPickerTopLimit)
  const enabled = limit > 0
  const open = enabled && menuTriggered
  const selectOwner = useMemo(
    () => createNativeChatTabOwnerSelector(terminalTabId),
    [terminalTabId]
  )
  const ownerWorktreeId = useAppStoreFieldsWhen(
    open,
    ['tabsByWorktree', 'unifiedTabsByWorktree'],
    selectOwner,
    null
  )
  // Set while rendering, so the menu's first paint and first highlight already include Top.
  // Fixed until the menu closes, so its rows never move under the pointer.
  const [snapshot, setSnapshot] = useState<Pick<
    NativeChatPickerMostUsed,
    'uses' | 'now' | 'canUse'
  > | null>(null)
  if (open !== (snapshot !== null)) {
    setSnapshot(open ? { ...latestNativeChatPickerUses(), canUse } : null)
  }

  // Read on mount for the first opening, and at each opening for the next one.
  useEffect(() => {
    if (enabled) {
      void refreshNativeChatPickerUses()
    }
  }, [enabled, open])

  // Before a workspace exists, the repo alone still names the project.
  const workspaceId = launchWorktreeId ?? ownerWorktreeId ?? launchRepoId ?? null
  return useMemo(
    () => (open && snapshot ? { ...snapshot, limit, workspaceId } : undefined),
    [limit, open, snapshot, workspaceId]
  )
}
