import type { PreloadApi } from '../../../../../preload/api-types'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import type { WindowShortcutAction } from '../../../../../shared/keybindings/window-shortcut-policy'

export type WebUiShortcutEventListeners = Pick<
  PreloadApi['ui'],
  | 'onOpenSettings'
  | 'onToggleLeftSidebar'
  | 'onToggleRightSidebar'
  | 'onToggleWorktreePalette'
  | 'onToggleFloatingTerminal'
  | 'onTerminalShortcutCaptured'
  | 'onToggleQuickOpen'
  | 'onToggleQuickCommandsMenu'
  | 'onOpenNewWorkspace'
  | 'onOpenWorkspaceBoard'
  | 'onOpenTasks'
  | 'onToggleAgentDashboard'
  | 'onSwitchRecentTab'
  | 'onJumpToWorktreeIndex'
  | 'onJumpToTabIndex'
  | 'onWorktreeHistoryNavigate'
  | 'onDictationKeyDown'
>

type ChannelPayloads = {
  openSettings: undefined
  toggleLeftSidebar: undefined
  toggleRightSidebar: { preferBrowserAddressBar?: boolean } | undefined
  toggleWorktreePalette: { openOnly?: boolean } | undefined
  toggleFloatingTerminal: undefined
  terminalShortcutCaptured: { actionId: KeybindingActionId }
  toggleQuickOpen: undefined
  toggleQuickCommandsMenu: undefined
  openNewWorkspace: undefined
  openWorkspaceBoard: undefined
  openTasks: undefined
  toggleAgentDashboard: undefined
  switchRecentTab: undefined
  jumpToWorktreeIndex: number
  jumpToTabIndex: number
  worktreeHistoryNavigate: 'back' | 'forward'
  dictationKeyDown: undefined
}

type ChannelName = keyof ChannelPayloads
type ListenerFor<K extends ChannelName> = ChannelPayloads[K] extends undefined
  ? () => void
  : (value: ChannelPayloads[K]) => void

type HandledActionType = Exclude<WindowShortcutAction['type'], 'forceReload' | 'zoom'>

export type WebUiShortcutEmitter = {
  listeners: WebUiShortcutEventListeners
  hasHandler: (action: WindowShortcutAction) => boolean
  emitAction: (action: WindowShortcutAction, options: { preferBrowserAddressBar: boolean }) => void
  emitTerminalShortcutCaptured: (actionId: KeybindingActionId) => void
}

export function createWebUiShortcutEmitter(lifecycle: {
  onAttach: () => void
  onDetach: () => void
}): WebUiShortcutEmitter {
  const channels: { [K in ChannelName]: Set<ListenerFor<K>> } = {
    openSettings: new Set(),
    toggleLeftSidebar: new Set(),
    toggleRightSidebar: new Set(),
    toggleWorktreePalette: new Set(),
    toggleFloatingTerminal: new Set(),
    terminalShortcutCaptured: new Set(),
    toggleQuickOpen: new Set(),
    toggleQuickCommandsMenu: new Set(),
    openNewWorkspace: new Set(),
    openWorkspaceBoard: new Set(),
    openTasks: new Set(),
    toggleAgentDashboard: new Set(),
    switchRecentTab: new Set(),
    jumpToWorktreeIndex: new Set(),
    jumpToTabIndex: new Set(),
    worktreeHistoryNavigate: new Set(),
    dictationKeyDown: new Set()
  }

  let subscriberCount = 0

  const subscribe = <K extends ChannelName>(channel: K, callback: ListenerFor<K>): (() => void) => {
    const set = channels[channel]
    if (set.has(callback)) {
      return () => {}
    }
    set.add(callback)
    subscriberCount += 1
    if (subscriberCount === 1) {
      lifecycle.onAttach()
    }
    let active = true
    return () => {
      if (!active) {
        return
      }
      active = false
      if (!set.delete(callback)) {
        return
      }
      subscriberCount -= 1
      if (subscriberCount === 0) {
        lifecycle.onDetach()
      }
    }
  }

  const emitVoid = (
    channel: {
      [K in ChannelName]: ChannelPayloads[K] extends undefined ? K : never
    }[ChannelName]
  ): void => {
    for (const listener of channels[channel]) {
      listener()
    }
  }

  const emitPayload = <T>(listeners: ReadonlySet<(value: T) => void>, value: T): void => {
    for (const listener of listeners) {
      listener(value)
    }
  }

  const channelForAction = (action: WindowShortcutAction): HandledActionType | null => {
    switch (action.type) {
      case 'forceReload':
      case 'zoom':
        // Browser owns native hard reload and page zoom (web's setZoomLevel does not scale the viewport).
        return null
      case 'openSettings':
      case 'toggleLeftSidebar':
      case 'toggleRightSidebar':
      case 'toggleWorktreePalette':
      case 'toggleFloatingTerminal':
      case 'toggleQuickOpen':
      case 'toggleQuickCommandsMenu':
      case 'openNewWorkspace':
      case 'openWorkspaceBoard':
      case 'openTasks':
      case 'toggleAgentDashboard':
      case 'switchRecentTab':
      case 'jumpToWorktreeIndex':
      case 'jumpToTabIndex':
      case 'worktreeHistoryNavigate':
      case 'dictationKeyDown':
        return action.type
    }
  }

  return {
    hasHandler: (action) => {
      const channel = channelForAction(action)
      return channel !== null && channels[channel].size > 0
    },
    emitAction: (action, options) => {
      switch (action.type) {
        case 'forceReload':
        case 'zoom':
          return
        case 'toggleRightSidebar':
          emitPayload(
            channels.toggleRightSidebar,
            options.preferBrowserAddressBar ? { preferBrowserAddressBar: true } : undefined
          )
          return
        case 'toggleWorktreePalette':
          emitPayload(channels.toggleWorktreePalette, undefined)
          return
        case 'jumpToWorktreeIndex':
          emitPayload(channels.jumpToWorktreeIndex, action.index)
          return
        case 'jumpToTabIndex':
          emitPayload(channels.jumpToTabIndex, action.index)
          return
        case 'worktreeHistoryNavigate':
          emitPayload(channels.worktreeHistoryNavigate, action.direction)
          return
        case 'openSettings':
        case 'toggleLeftSidebar':
        case 'toggleFloatingTerminal':
        case 'toggleQuickOpen':
        case 'toggleQuickCommandsMenu':
        case 'openNewWorkspace':
        case 'openWorkspaceBoard':
        case 'openTasks':
        case 'toggleAgentDashboard':
        case 'switchRecentTab':
        case 'dictationKeyDown':
          emitVoid(action.type)
      }
    },
    emitTerminalShortcutCaptured: (actionId) => {
      emitPayload(channels.terminalShortcutCaptured, { actionId })
    },
    listeners: {
      onOpenSettings: (cb) => subscribe('openSettings', cb),
      onToggleLeftSidebar: (cb) => subscribe('toggleLeftSidebar', cb),
      onToggleRightSidebar: (cb) => subscribe('toggleRightSidebar', cb),
      onToggleWorktreePalette: (cb) => subscribe('toggleWorktreePalette', cb),
      onToggleFloatingTerminal: (cb) => subscribe('toggleFloatingTerminal', cb),
      onTerminalShortcutCaptured: (cb) => subscribe('terminalShortcutCaptured', cb),
      onToggleQuickOpen: (cb) => subscribe('toggleQuickOpen', cb),
      onToggleQuickCommandsMenu: (cb) => subscribe('toggleQuickCommandsMenu', cb),
      onOpenNewWorkspace: (cb) => subscribe('openNewWorkspace', cb),
      onOpenWorkspaceBoard: (cb) => subscribe('openWorkspaceBoard', cb),
      onOpenTasks: (cb) => subscribe('openTasks', cb),
      onToggleAgentDashboard: (cb) => subscribe('toggleAgentDashboard', cb),
      onSwitchRecentTab: (cb) => subscribe('switchRecentTab', cb),
      onJumpToWorktreeIndex: (cb) => subscribe('jumpToWorktreeIndex', cb),
      onJumpToTabIndex: (cb) => subscribe('jumpToTabIndex', cb),
      onWorktreeHistoryNavigate: (cb) => subscribe('worktreeHistoryNavigate', cb),
      onDictationKeyDown: (cb) => subscribe('dictationKeyDown', cb)
    }
  }
}
