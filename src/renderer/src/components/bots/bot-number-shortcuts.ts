import { openBotHomeTab, readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { isBotHostDown } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import {
  selectActiveTabForWorktree,
  selectFrontTab
} from '@/store/slices/tabs/active-tab-selection'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { NUMBER_SHORTCUT_EVENTS } from '#shared/keybindings/number-shortcut-events'
import { isBotSideChatTab } from '#shared/bots/chats/bot-home-tab'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { findBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { BOT_SLOT_COUNT, chatSlots, readBotSlots } from './bot-number-slots'
import { openBotSession } from './chats/bot-session-open'

export function registerBotNumberShortcuts(unsubs: (() => void)[]): void {
  if (!isMainWindow()) {
    return
  }
  // Even a digit handled by the default route (e.g. workspace 8) supersedes a pending Home.
  let revision = 0
  unsubs.push(() => {
    revision++
  })
  for (const kind of ['workspace', 'tab'] as const) {
    const type = NUMBER_SHORTCUT_EVENTS[kind]
    const handle = (event: Event): void => {
      if (!(event instanceof UIEvent) || !event.cancelable) {
        return
      }
      const request = ++revision
      if (tryBotNumberShortcut(kind, event.detail, () => request === revision)) {
        event.preventDefault()
      }
    }
    window.addEventListener(type, handle)
    unsubs.push(() => window.removeEventListener(type, handle))
  }
}

function tryBotNumberShortcut(
  kind: 'workspace' | 'tab',
  index: number,
  latest: () => boolean
): boolean {
  if (index < 0 || index >= (kind === 'workspace' ? BOT_SLOT_COUNT : 6)) {
    return false
  }
  const state = useAppStore.getState()
  const front = selectFrontTab(state)
  if (
    front?.contentType !== 'agent-session' ||
    state.activeModal !== 'none' ||
    state.activePendingCreationId ||
    // The Start page sits over the still-selected bot chat; its own digit routes must win.
    selectStartPageShown(state) ||
    isBotGroupMemberSession(front.entityId) ||
    !readBotsEnabled()
  ) {
    return false
  }
  const profileId = state.activeOrcaProfileId
  if (!profileId) {
    return false
  }
  const slots = readBotSlots(profileId)
  if (!slots.some(Boolean)) {
    return false
  }
  const bots = readBots()
  const current = findBotForChatTab(
    bots,
    front.worktreeId,
    front.executionHostId,
    hostlessChatsAreLocal(state, front.worktreeId)
  )
  if (!current || front.worktreeId !== folderWorkspaceKey(current.folderWorkspaceId)) {
    return false
  }
  if (
    document.activeElement?.closest(
      '[data-floating-terminal-panel], [data-right-sidebar-panel], [data-shortcut-recorder-active], .monaco-editor, .xterm, [data-browser-keyboard-proxy]'
    )
  ) {
    return false
  }
  // Unassigned workspace digits keep their normal route even behind an overlay.
  if (kind === 'workspace' && !slots[index]) {
    return false
  }
  if (hasVisibleOverlay()) {
    return true
  }
  const bot = kind === 'workspace' ? bots.find((item) => botRefKey(item) === slots[index]) : current
  if (!bot || isBotHostDown(bot.hostId)) {
    return true
  }
  const openHome = (): void => {
    void openBotHomeTab(bot, {
      current: () => {
        const now = useAppStore.getState()
        const selected = selectFrontTab(now)
        return (
          latest() &&
          now.activeOrcaProfileId === profileId &&
          selected?.id === front.id &&
          selected.worktreeId === front.worktreeId &&
          selected.executionHostId === front.executionHostId
        )
      }
    })
  }
  const workspace = folderWorkspaceKey(bot.folderWorkspaceId)
  const local = hostlessChatsAreLocal(state, workspace)
  if (kind === 'workspace') {
    // A workspace retains its selected tab while another bot is in front.
    const last = selectActiveTabForWorktree(state, workspace)
    if (last && isBotSideChatTab(last, bot, local) && !isBotGroupMemberSession(last.entityId)) {
      openBotSession(bot, last.entityId)
    } else {
      openHome()
    }
    return true
  }
  if (index === 0) {
    openHome()
    return true
  }
  const tabs = state.unifiedTabsByWorktree[workspace] ?? []
  const order = state.groupsByWorktree[workspace]?.flatMap((group) => group.tabOrder) ?? []
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const open = new Set<string>()
  for (const id of new Set([...order, ...byId.keys()])) {
    const tab = byId.get(id)
    if (
      tab &&
      !tab.isPreview &&
      isBotSideChatTab(tab, bot, local) &&
      !isBotGroupMemberSession(tab.entityId)
    ) {
      open.add(tab.entityId)
    }
  }
  const session = chatSlots(profileId, bot, [...open])[index - 1]
  if (session) {
    openBotSession(bot, session)
  }
  return true
}
