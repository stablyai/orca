import React, { useLayoutEffect } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { selectWorkspaceListOpen } from '@/components/app-rail/app-rail-layout'
import { SectionCollapseAllButton } from '@/components/sidebar/worktree-list/controls/SectionCollapseAllButton'
import { useTranslate } from '@/i18n/use-translate'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { subscribeOverlayFocusChanges } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { BotCollapseAll } from './use-bot-collapse-all'

export function BotsCollapseAllButton({
  collapseAll
}: {
  collapseAll: BotCollapseAll
}): React.JSX.Element {
  const t = useTranslate()
  const [shortcut] = useShortcutKeyComboDetails('sidebar.bots.toggleAllRows')
  const sidebarAvailable = useAppStoreFields(
    ['activeModal', 'activeView', 'settings', 'appRailIntroStage', 'sidebarOpen'],
    (state) => state.activeModal === 'none' && selectWorkspaceListOpen(state)
  )
  const enabled = sidebarAvailable && Boolean(shortcut)
  useLayoutEffect(() => {
    if (!enabled || isWebClientLocation()) {
      return
    }
    let reported = false
    const report = (available: boolean): void => {
      if (reported !== available) {
        reported = available
        window.api.ui.setBotRowsShortcutAvailable(available)
      }
    }
    let unsubscribe: (() => void) | undefined
    const sync = (): void => {
      if (document.activeElement?.tagName !== 'WEBVIEW') {
        unsubscribe?.()
        unsubscribe = undefined
        report(false)
        return
      }
      if (!unsubscribe) {
        unsubscribe = subscribeOverlayFocusChanges(sync, [
          'data-shortcut-recorder-active',
          'aria-hidden'
        ])
      }
      report(!hasVisibleOverlay() && !document.querySelector('[data-shortcut-recorder-active]'))
    }
    // Entering a guest can blur the host window without a DOM focusin.
    window.addEventListener('blur', sync, true)
    window.addEventListener('focus', sync, true)
    sync()
    return () => {
      window.removeEventListener('blur', sync, true)
      window.removeEventListener('focus', sync, true)
      unsubscribe?.()
      report(false)
    }
  }, [enabled])
  return (
    // Above the header's fold button, so it takes its own clicks.
    <span className="relative flex">
      <SectionCollapseAllButton
        allCollapsed={collapseAll.allCollapsed}
        onToggle={collapseAll.toggle}
        collapseLabel={t('bots.section.collapseAll', 'Collapse all bots')}
        expandLabel={t('bots.section.expandAll', 'Expand all bots')}
        shortcut={shortcut}
        toggleAttributes={{ 'data-bots-collapse-toggle': enabled ? 'bound' : '' }}
      />
    </span>
  )
}
