import {
  shouldActivateOpenedMobileSessionTab,
  type OpenedMobileSessionTabActivationState
} from '../../session/tabs/opened-mobile-session-tab'

export type FileTapSessionTab = {
  id: string
  relativePath?: string
  mode?: 'edit' | 'diff'
}

type OpenedWorktreeTabActivationOptions<T extends FileTapSessionTab> = {
  fetchSessionTabs: () => Promise<void>
  getSessionTabs: () => readonly T[]
  getActiveSessionTabId: () => string | null
  getActivationState: (activated: boolean) => OpenedMobileSessionTabActivationState
  switchSessionTab: (tab: T) => void
  scheduleDelayedAction: (callback: () => void, delayMs: number) => unknown
}

export function scheduleOpenedWorktreeTabActivation<T extends FileTapSessionTab>(
  options: OpenedWorktreeTabActivationOptions<T>,
  openedPath: string
): void {
  let activated = false
  const activateOpenedTab = async (): Promise<void> => {
    if (!shouldActivateOpenedMobileSessionTab(options.getActivationState(activated))) {
      return
    }
    await options.fetchSessionTabs()
    if (!shouldActivateOpenedMobileSessionTab(options.getActivationState(activated))) {
      return
    }
    const opened = options
      .getSessionTabs()
      .find((tab) => tab.relativePath === openedPath && tab.mode !== 'diff')
    if (!opened) {
      return
    }
    if (options.getActiveSessionTabId() !== opened.id) {
      options.switchSessionTab(opened)
    }
    activated = true
  }

  options.scheduleDelayedAction(() => void activateOpenedTab(), 300)
  options.scheduleDelayedAction(() => void activateOpenedTab(), 900)
  options.scheduleDelayedAction(() => void activateOpenedTab(), 1800)
}
