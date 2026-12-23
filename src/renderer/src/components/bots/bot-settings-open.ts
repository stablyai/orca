import { useLayoutEffect, useRef, type RefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { openBotHome, openBotWorkspace, readBots } from '@/lib/bot-catalog'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { botConnectorRowKey, openBotConnectorPage } from './bot-connector-page'
import { botErrorMessage } from './bot-presentation'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  type BotSettingsHost,
  type BotSettingsPage,
  type BotSettingsPlace as BotSettingsViewPlace,
  setBotSettingsPlace
} from './settings-view/bot-settings-place'

/** A subpage of the bot's settings, or Memory on its History; absent opens the root. */
export type BotSettingsPlace = BotSettingsPage | 'memory-history'

function viewPlace(botId: string, place: BotSettingsPlace | undefined): BotSettingsViewPlace {
  if (place === 'memory-history') {
    return { botId, page: 'memory', memoryTab: 'history' }
  }
  return { botId, page: place ?? null }
}

/** The bot in Settings › Bots, its view at `place`. */
export function openBotSettingsPage(botId: string, place?: BotSettingsPlace): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  setBotSettingsPlace('page', viewPlace(botId, place))
  openSettingsTarget({ pane: 'bots', repoId: null, sectionId: botId })
  openSettingsPage()
}

/** The bot's page with its panel's Activity tab showing its settings; false when its page can't open. */
function openBotSettingsPanel(bot: Bot, place: BotSettingsPlace | undefined): boolean {
  if (!openBotHome(bot)) {
    return false
  }
  setBotSettingsPlace('panel', viewPlace(bot.id, place))
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-activity')
  setRightSidebarOpen(true)
  return true
}

/** The host a link opens the view in: Settings while Settings shows, else the bot's panel. */
function linkHost(): BotSettingsHost {
  return useAppStore.getState().activeView === 'settings' ? 'page' : 'panel'
}

/**
 * The bot's settings at `place`, in the host the link was clicked in: Settings › Bots from Settings,
 * else the bot's panel, which switches to the bot's page first. Settings when its page can't open.
 */
export function openBotSettings(botId: string, place?: BotSettingsPlace): void {
  const bot = readBots().find((entry) => entry.id === botId)
  if (
    linkHost() !== 'page' &&
    bot &&
    routeBotOpen(bot, place ? { kind: 'settings', place } : { kind: 'settings' })
  ) {
    return
  }
  if (linkHost() === 'page' || !bot || !openBotSettingsPanel(bot, place)) {
    openBotSettingsPage(botId, place)
  }
}

/** The bot's page with its Connectors tab showing; false when its page can't open. */
export function openBotConnectorsTab(bot: Bot, entryKey?: string): boolean {
  if (
    routeBotOpen(
      bot,
      entryKey && entryKey.length > 0 ? { kind: 'connectors', entryKey } : { kind: 'connectors' }
    )
  ) {
    return true
  }
  if (!openBotHome(bot)) {
    return false
  }
  openBotConnectorPage(entryKey === undefined ? null : botConnectorRowKey(bot, entryKey))
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-connectors')
  setRightSidebarOpen(true)
  return true
}

type MountedBotChatsPanel = {
  readonly element: HTMLElement
  readonly workspaceId: string
  readonly hostId: ExecutionHostId
}

let mountedBotChatsPanel: MountedBotChatsPanel | null = null
let pendingBotChatsFocusCancel: (() => void) | null = null

function cancelPendingBotChatsFocus(): void {
  pendingBotChatsFocusCancel?.()
  pendingBotChatsFocusCancel = null
}

function panelMatchesActiveBot(
  panel: MountedBotChatsPanel,
  state: Pick<
    ReturnType<typeof useAppStore.getState>,
    'activeWorktreeId' | 'activeWorkspaceExecutionHostId'
  >
): boolean {
  return (
    panel.element.isConnected &&
    panel.workspaceId === state.activeWorktreeId &&
    (state.activeWorkspaceExecutionHostId == null ||
      panel.hostId === state.activeWorkspaceExecutionHostId)
  )
}

/** Registers the mounted Chats panel element and fulfills any pending reveal focus request. */
export function registerBotChatsPanelElement(
  element: HTMLElement,
  workspaceId: string,
  hostId: ExecutionHostId
): () => void {
  const entry: MountedBotChatsPanel = { element, workspaceId, hostId }
  mountedBotChatsPanel = entry
  if (pendingBotChatsFocusCancel) {
    const state = useAppStore.getState()
    if (
      state.rightSidebarOpen &&
      state.rightSidebarTab === 'bot-chats' &&
      panelMatchesActiveBot(entry, state)
    ) {
      cancelPendingBotChatsFocus()
      element.focus({ preventScroll: true })
    }
  }
  return () => {
    if (mountedBotChatsPanel === entry) {
      mountedBotChatsPanel = null
    }
  }
}

/** Returns a ref that registers the mounted Chats panel and fulfills any pending reveal focus. */
export function useBotChatsPanelRef(
  workspaceId: string,
  hostId: ExecutionHostId
): RefObject<HTMLDivElement | null> {
  const panelRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = panelRef.current
    return element ? registerBotChatsPanelElement(element, workspaceId, hostId) : undefined
  }, [workspaceId, hostId])
  return panelRef
}

export function showBotChatsOpenFailedToast(): void {
  toast.error(translate('bots.chats.openFailed', "Couldn't open this bot's chats."))
}

const BOT_CHATS_FOCUS_KEYS = [
  'rightSidebarOpen',
  'rightSidebarTab',
  'activeView',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId'
] as const

/** Shows the open bot's panel at its Chats tab, and moves focus into it once mounted. */
export function revealBotChats(): void {
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-chats')
  setRightSidebarOpen(true)
  cancelPendingBotChatsFocus()
  const state = useAppStore.getState()
  if (mountedBotChatsPanel && panelMatchesActiveBot(mountedBotChatsPanel, state)) {
    mountedBotChatsPanel.element.focus({ preventScroll: true })
    return
  }
  const { activeWorktreeId, activeWorkspaceExecutionHostId, activeView } = state
  pendingBotChatsFocusCancel = subscribeAppStoreKeys(BOT_CHATS_FOCUS_KEYS, () => {
    const next = useAppStore.getState()
    if (
      !next.rightSidebarOpen ||
      next.rightSidebarTab !== 'bot-chats' ||
      next.activeView !== activeView ||
      next.activeWorktreeId !== activeWorktreeId ||
      next.activeWorkspaceExecutionHostId !== activeWorkspaceExecutionHostId
    ) {
      cancelPendingBotChatsFocus()
    }
  })
}

/** The bot's page with its Chats tab showing, preserving its active chat tab; routes to the owning window if popped out. */
export async function openBotChatsTab(
  bot: Bot,
  onOpened?: () => void,
  options?: {
    readonly current?: () => boolean
    readonly reportFailure?: boolean
    readonly openHome?: (bot: Bot) => boolean
    readonly internalIntent?: boolean
  }
): Promise<boolean> {
  const openLocally = async (): Promise<boolean> => {
    let superseded = false
    try {
      const opened = await openBotWorkspace(bot, {
        ...(options?.current ? { current: options.current } : {}),
        ...(options?.openHome ? { openHome: options.openHome } : {}),
        ...(options?.internalIntent ? { internalIntent: true } : {}),
        onSuperseded: () => {
          superseded = true
        }
      })
      if (opened && options?.current?.() !== false) {
        onOpened?.()
        revealBotChats()
        return true
      }
      if (!opened && !superseded && options?.reportFailure && options.current?.() !== false) {
        showBotChatsOpenFailedToast()
      }
      return false
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
      return false
    }
  }
  if (
    routeBotOpen(bot, { kind: 'chats' }, (ok) => {
      if (ok || options?.current?.() === false) {
        return
      }
      if (isWorkspaceOwnedByThisWindow(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)) {
        void openLocally()
        return
      }
      showBotChatsOpenFailedToast()
    })
  ) {
    return true
  }
  return openLocally()
}
