import React, { useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { getTitlebarSidebarToggle } from '@/components/app-rail/titlebar-sidebar-toggle-ref'
import { useDialogFocusReturn } from '@/components/dismiss/use-dialog-focus-return'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { restartOrcaFromUi } from '@/lib/app-restart/restart-orca-from-ui'
import type { HelpMenuItems } from './HelpMenuItems'
import type * as SidebarFeedbackDialogModule from '../sidebar-feedback/SidebarFeedbackDialog'

// Keep feedback off the boot graph; menu warming and selection share the same lazy module entry.
const loadSidebarFeedbackDialog = (): Promise<typeof SidebarFeedbackDialogModule> =>
  import('../sidebar-feedback/SidebarFeedbackDialog')

const SidebarFeedbackDialog = lazyWithRetry(
  () => loadSidebarFeedbackDialog().then((module) => ({ default: module.SidebarFeedbackDialog })),
  { reloadKey: 'sidebar-feedback-dialog' }
)

export type SetupMilestones = { done: number; total: number }

/** Help's menu rows and feedback dialog, so the same Help can open from its own button or as a More submenu. */
export type HelpMenuController = {
  itemProps: React.ComponentProps<typeof HelpMenuItems>
  dialog: React.ReactNode
  handleMenuOpenChange: (open: boolean) => void
}

/** `app`: only the rows that act on Orca itself (the rail's account menu lists feedback and links on its own). */
export type HelpMenuScope = 'all' | 'app'

export function useHelpMenuController(
  milestones: SetupMilestones | null,
  scope: HelpMenuScope = 'all'
): HelpMenuController {
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  // Retain the mounted dialog through its closing animation.
  const [feedbackDialogMounted, setFeedbackDialogMounted] = useState(false)
  const returnFeedbackFocus = useDialogFocusReturn(feedbackOpen, {
    fallback: getTitlebarSidebarToggle,
    matchLabel: false
  })
  const t = useTranslate()
  const [isRestartingOrca, setIsRestartingOrca] = useState(false)
  const lastShowOnboardingAtRef = React.useRef(0)
  const mountedRef = useMountedRef()

  // Owned here, not by the menu items: selecting Restart closes the menu and unmounts the items,
  // so a failure handled there would never clear isRestartingOrca or show the error.
  const handleRestartOrca = (): void => {
    if (isRestartingOrca) {
      return
    }
    setIsRestartingOrca(true)
    restartOrcaFromUi(t, {
      canReport: () => mountedRef.current,
      onFailed: () => setIsRestartingOrca(false)
    })
  }

  const handleMenuOpenChange = (open: boolean): void => {
    if (open) {
      // Warm while users read the menu so feedback is loaded before selection.
      void loadSidebarFeedbackDialog().catch(() => {})
    }
  }

  const handleOpenFeedback = (): void => {
    setFeedbackDialogMounted(true)
    setFeedbackOpen(true)
  }

  return {
    itemProps: {
      milestones,
      scope,
      isRestartingOrca,
      onRestartOrca: handleRestartOrca,
      onOpenFeedback: handleOpenFeedback,
      lastShowOnboardingAtRef
    },
    dialog: (
      <>
        {feedbackDialogMounted ? (
          <React.Suspense fallback={null}>
            <SidebarFeedbackDialog
              open={feedbackOpen}
              onOpenChange={setFeedbackOpen}
              onCloseAutoFocus={returnFeedbackFocus}
            />
          </React.Suspense>
        ) : null}
      </>
    ),
    handleMenuOpenChange
  }
}
