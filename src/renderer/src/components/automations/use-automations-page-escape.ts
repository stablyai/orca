import { useTranslate } from '@/i18n/use-translate'
import type { AutomationPageBack } from './AutomationsPageFrame'
import { useCallback, useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { AutomationsPageLocalState } from './use-automations-page-local-state'
import type { AutomationsPageStoreState } from './use-automations-page-store-state'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import type { AutomationsPageNavigation } from './automations-page-navigation'

export function useAutomationsPageEscape({
  store,
  local,
  navigation,
  automationName
}: {
  store: AutomationsPageStoreState
  local: AutomationsPageLocalState
  navigation: AutomationsPageNavigation
  automationName?: string
}): AutomationPageBack {
  const t = useTranslate()
  const { activeModal, closeAutomationsPage } = store
  // Why: the sidebar tab mounts this hook while another view is active; Escape there belongs to that view.
  const pageActive = useAppStoreKey('activeView', (view) => view === 'automations')
  const {
    createOpen,
    deleteTarget,
    externalDeleteTarget,
    isDetailOpen,
    activePaneTab,
    pageView,
    runPageOrigin,
    runNotFound
  } = local
  const goBack = useCallback(() => {
    if (pageView !== 'run' && !isDetailOpen && pageView !== 'runs') {
      closeAutomationsPage()
      return
    }
    // Preserve Forward when returning to the previous history entry.
    useAppStore.getState().setAutomationsPageNextVisitMode('return')
    if (pageView === 'run') {
      if (
        !runNotFound ||
        runNotFound.origin === 'runs' ||
        (runNotFound.kind === 'run' && isDetailOpen)
      ) {
        navigation.returnFromRun(runPageOrigin)
      } else {
        navigation.showList()
      }
    } else if (isDetailOpen && activePaneTab === 'runs') {
      navigation.showSelectedAutomation()
    } else {
      navigation.showList()
    }
  }, [
    activePaneTab,
    closeAutomationsPage,
    isDetailOpen,
    navigation,
    pageView,
    runNotFound,
    runPageOrigin
  ])
  useEffect(() => {
    if (
      !pageActive ||
      createOpen ||
      deleteTarget ||
      externalDeleteTarget ||
      activeModal !== 'none'
    ) {
      return
    }

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) {
        return
      }

      // Popovers and menus are outside the store modal registry and own Escape.
      if (hasVisibleOverlay()) {
        return
      }

      const target = event.target
      if (target instanceof Element) {
        // Fields that clear their own value on Escape consume this press.
        if (target.getAttribute('data-escape-clears-value') === 'true') {
          return
        }

        // Esc first exits field focus, then exits the page, matching the Tasks page.
        if (
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          (target instanceof HTMLElement && target.isContentEditable) ||
          target.matches('[contenteditable="true"], [contenteditable=""]')
        ) {
          event.preventDefault()
          if (target instanceof HTMLElement) {
            target.blur()
          }
          return
        }
      }

      event.preventDefault()
      goBack()
    }

    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [activeModal, pageActive, createOpen, deleteTarget, externalDeleteTarget, goBack])
  const listLabel = t('auto.components.automations.AutomationsPage.77c2778945', 'Automations')
  const runsLabel = t('auto.components.automations.AutomationsPage.0e110a3469', 'Runs')
  const destination =
    pageView === 'run'
      ? runPageOrigin === 'automation'
        ? (automationName ?? listLabel)
        : runsLabel
      : isDetailOpen && activePaneTab === 'runs'
        ? (automationName ?? listLabel)
        : listLabel
  return {
    label: t('settings.breadcrumb.back', 'Back to {{label}}', { label: destination }),
    onBack: goBack
  }
}
