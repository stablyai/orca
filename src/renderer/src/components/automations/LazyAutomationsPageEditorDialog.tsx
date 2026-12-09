import React, { Suspense } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { AutomationsPageController } from './use-automations-page-controller'

export const LazyAutomationsPageEditorDialogComponent = lazyWithPreload(() =>
  import('./AutomationsPageEditorDialog').then((module) => ({
    default: module.AutomationsPageEditorDialog
  }))
)

export function LazyAutomationsPageEditorDialog({
  controller
}: {
  controller: AutomationsPageController
}): React.JSX.Element | null {
  if (!controller.local.createOpen) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <LazyAutomationsPageEditorDialogComponent controller={controller} />
    </Suspense>
  )
}
