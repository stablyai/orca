import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import type {
  SettingsNavigationTarget,
  SettingsNavTarget
} from '@/components/settings/navigation/settings-navigation-types'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type QuiboOpenSettings = (pane?: SettingsNavTarget) => void
export type QuiboOrgPageId =
  | 'overview'
  | 'members'
  | 'workflows'
  | 'secrets'
  | 'integrations'
  | 'remote-hosts'
  | 'budgets'

export type QuiboSettingsWindowState = {
  /** Follows Orca's `activeView`, so its own shortcuts and links open and close the window too. */
  open: boolean
  /** Null shows the app settings. */
  orgPage: QuiboOrgPageId | null
  openSettings: QuiboOpenSettings
  openOrgPage: (page: QuiboOrgPageId) => void
  /** Back to the app settings page that was last on screen. */
  showAppSettings: () => void
  /** Asks about unsaved edits first; `then` runs only after the window closed. */
  requestClose: (then?: () => void) => void
  onClosed: (event: Event) => void
}

const isOpen = (): boolean => useAppStore.getState().activeView === 'settings'

/** What to focus after closing: a menu or popover is gone by then, so its trigger. */
function findOpener(): HTMLElement | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active === document.body) {
    return null
  }
  const menu = active.closest('[role="menu"]')
  const menuTrigger = document.getElementById(menu?.getAttribute('aria-labelledby') ?? '')
  const popover = active.closest('[data-slot="popover-content"]')
  const popoverTrigger = popover?.id
    ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(popover.id)}"]`)
    : null
  return menuTrigger ?? popoverTrigger ?? active
}

export function useQuiboSettingsWindow(
  target: RuntimeClientTarget,
  hasOrganisation: boolean
): QuiboSettingsWindowState {
  const open = useAppStoreKey('activeView', (activeView) => activeView === 'settings')
  const navTarget = useAppStoreKey('settingsNavigationTarget')
  const [orgPage, setOrgPage] = useState<QuiboOrgPageId | null>(null)
  /** Only puts the app settings behind an organisation page on the selected computer. */
  const [backgroundTarget, setBackgroundTarget] = useState<SettingsNavigationTarget | null>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  /** Later computer changes must not move the page the person is on. */
  const hostChosenRef = useRef(false)

  // A link to a settings page wins over the organisation page on screen.
  const linked = navTarget !== null && navTarget !== backgroundTarget
  if (open && orgPage !== null && (linked || !hasOrganisation)) {
    setOrgPage(null)
  }

  useLayoutEffect(() => {
    if (open && !openerRef.current) {
      openerRef.current = findOpener()
    }
  }, [open])
  // Settings opened by Orca's shortcut names no page; keep it on the selected computer.
  useLayoutEffect(() => {
    if (!open) {
      hostChosenRef.current = false
      return
    }
    if (!hostChosenRef.current && !useAppStore.getState().settingsNavigationTarget) {
      appStoreActions.openSettingsTarget({ pane: 'general', repoId: null, hostScope: target })
    }
    hostChosenRef.current = true
  }, [open, target])

  const openSettings = useCallback<QuiboOpenSettings>(
    (pane = 'general') => {
      if (!isOpen()) {
        openerRef.current = findOpener()
      }
      setOrgPage(null)
      appStoreActions.openSettingsTarget({ pane, repoId: null, hostScope: target })
      appStoreActions.openSettingsPage()
    },
    [target]
  )
  const openOrgPage = useCallback(
    (page: QuiboOrgPageId) => {
      if (!isOpen()) {
        openerRef.current = findOpener()
        const behind: SettingsNavigationTarget = {
          pane: 'general',
          repoId: null,
          hostScope: target
        }
        setBackgroundTarget(behind)
        appStoreActions.openSettingsTarget(behind)
        appStoreActions.openSettingsPage()
      }
      setOrgPage(page)
    },
    [target]
  )
  const showAppSettings = useCallback(() => setOrgPage(null), [])
  const requestClose = useCallback((then?: () => void) => {
    if (!isOpen()) {
      return
    }
    void leaveSettingsThen(isOpen, () => {
      appStoreActions.closeSettingsPage()
      then?.()
    })
  }, [])
  const onClosed = useCallback((event: Event) => {
    event.preventDefault()
    setOrgPage(null)
    const opener = openerRef.current
    openerRef.current = null
    const fallback = document.querySelector<HTMLElement>('[data-testid="quibo-personal-menu"]')
    if (opener) {
      ;(opener.isConnected ? opener : fallback)?.focus()
    }
  }, [])

  return {
    open,
    orgPage,
    openSettings,
    openOrgPage,
    showAppSettings,
    requestClose,
    onClosed
  }
}
