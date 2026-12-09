import React, { Suspense, useEffect, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { AutomationsPageController } from './use-automations-page-controller'

export const LazyAutomationsPageEditorDialogComponent = lazyWithPreload(() =>
  import('./AutomationsPageEditorDialog').then((module) => ({
    default: module.AutomationsPageEditorDialog
  }))
)

export function preloadAutomationsEditorDialog(): void {
  void LazyAutomationsPageEditorDialogComponent.preload()
}

export function LazyAutomationsPageEditorDialog({
  controller
}: {
  controller: AutomationsPageController
}): React.JSX.Element | null {
  const { createOpen } = controller.local
  const [hasOpened, setHasOpened] = useState(createOpen)

  useEffect(() => {
    if (createOpen && !hasOpened) {
      setHasOpened(true)
    }
  }, [createOpen, hasOpened])

  // Stay mounted once opened so Radix Presence runs the dialog's exit animation on close.
  if (!hasOpened && !createOpen) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <LazyAutomationsPageEditorDialogComponent controller={controller} />
    </Suspense>
  )
}
