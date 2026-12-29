import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { createListenerSet } from '../../../../shared/collections/listener-set'
import { noteSidebarViewSave } from '@/diagnostics/telemetry/feature-education-telemetry'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'

// The example and picker share the latest choice even across Next and Back.
const listeners = createListenerSet()
let pending: boolean | undefined

export function usePendingWorkspaceView(): boolean | undefined {
  return useSyncExternalStore(listeners.subscribe, () => pending)
}

export function showWorkspaces(workspaces: boolean): void {
  const saving = pending !== undefined
  pending = workspaces
  listeners.notify()
  if (!saving) {
    noteSidebarViewSave(saveChoices())
  }
}

async function saveChoices(): Promise<void> {
  while (pending !== undefined) {
    const workspaces: boolean = pending
    const saved = useAppStore.getState().settings?.unifiedSidebarView
    try {
      await appStoreActions.updateSettingsOrThrow({ unifiedSidebarView: { ...saved, workspaces } })
    } catch {
      if (pending === workspaces) {
        toast.error(
          translate(
            'settings.sidebarSections.intro.failed',
            'Could not save sidebar settings. Try again.'
          )
        )
      }
    }
    if (pending === workspaces) {
      pending = undefined
      listeners.notify()
    }
  }
}
