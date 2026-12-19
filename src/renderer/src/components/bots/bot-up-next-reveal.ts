import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { openBotHome, openBotWorkspace } from '@/lib/bot-catalog'
import { readSharedBotPendingOpenRevision } from '@/lib/shared-bot-pending-open'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { beginBotSuggestionsRequest, cancelBotSuggestionsRequest } from './items/bot-item-open'
import { askPanelBeforeOpeningSuggestions } from './settings-view/bot-settings-leave-guard'
import { readBotSettingsPlace } from './settings-view/bot-settings-place'
import { watchBotPanelNavigation } from './use-bot-panel-memory'

export function botUpNextGlowScope(bot: BotRef): string {
  return `bot-up-next:${botRefKey(bot)}`
}

function isActive(bot: Bot): boolean {
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  return (
    activeWorktreeId === folderWorkspaceKey(bot.folderWorkspaceId) &&
    (!activeWorkspaceExecutionHostId || activeWorkspaceExecutionHostId === bot.hostId)
  )
}

export async function openBotUpNext(bot: Bot, latestClick: () => boolean): Promise<boolean> {
  // A newer shared bot selection can go offline without changing the active workspace.
  const sharedOpenRevision = readSharedBotPendingOpenRevision()
  const place = readBotSettingsPlace('panel')
  const pending = useAppStore.getState().activePendingCreationId
  let activating: ReturnType<typeof useAppStore.getState> | undefined
  const activate = (target: Bot): boolean => {
    activating = useAppStore.getState()
    try {
      return openBotHome(target)
    } finally {
      activating = undefined
    }
  }
  const stop = watchBotPanelNavigation(() => {
    const state = useAppStore.getState()
    // Activating the target synchronously dismisses the creation visible at click time.
    if (
      activating &&
      pending !== null &&
      activating.activePendingCreationId === pending &&
      state.activePendingCreationId === null &&
      state.activeWorktreeId === folderWorkspaceKey(bot.folderWorkspaceId) &&
      state.activeWorkspaceExecutionHostId === bot.hostId &&
      state.rightSidebarOpen === activating.rightSidebarOpen &&
      state.rightSidebarRouteRequestId === activating.rightSidebarRouteRequestId
    ) {
      return
    }
    opening.finish(false)
  })
  let stopSwitch: (() => void) | undefined
  const opening = beginBotSuggestionsRequest(bot, () => {
    stop()
    stopSwitch?.()
  })
  const current = (): boolean =>
    latestClick() &&
    opening.current() &&
    readSharedBotPendingOpenRevision() === sharedOpenRevision &&
    readBotSettingsPlace('panel') === place
  let opened = false
  try {
    // Switching bots unmounts the editor. Even the active bot can wait for a chat tab past a Memory write.
    if (place?.page && (place.page === 'memory' || !isActive(bot))) {
      stopSwitch = subscribeAppStoreKeys(
        ['activeWorktreeId', 'activeWorkspaceExecutionHostId', 'activeView'],
        cancelBotSuggestionsRequest
      )
      if (!(await askPanelBeforeOpeningSuggestions(() => opening.finish(false))) || !current()) {
        return false
      }
      stopSwitch()
      stopSwitch = undefined
    }
    opened = (await openBotWorkspace(bot, { current, activate })) && current() && isActive(bot)
    return opened
  } finally {
    opening.finish(opened)
  }
}
