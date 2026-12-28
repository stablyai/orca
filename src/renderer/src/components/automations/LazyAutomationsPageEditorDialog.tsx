import React, { Suspense, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { loadAfterMonacoUiLocale } from '@/lib/editor/monaco/monaco-ui-locale'
import type { AutomationsPageController } from './use-automations-page-controller'

export const LazyAutomationsPageEditorDialogComponent = lazyWithPreload(() =>
  loadAfterMonacoUiLocale(() => import('./AutomationsPageEditorDialog')).then((module) => ({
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

  if (createOpen && !hasOpened) {
    setHasOpened(true)
  }

  // Stay mounted once opened so Radix Presence runs the dialog's exit animation on close.
  if (!hasOpened) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <LazyAutomationsPageEditorDialogComponent controller={controller} />
    </Suspense>
  )
}
