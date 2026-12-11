import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { usePreloadAfterInputQuiet } from '@/app-shell/startup/use-preload-after-input-quiet'
import { useAppStore } from '@/store/index'

export const NewWorkspaceComposerModal = lazyWithPreload(
  () => import('./NewWorkspaceComposerModal'),
  {
    reloadKey: 'modal.new-workspace-composer',
    canRecover: () => useAppStore.getState().activeModal === 'new-workspace-composer'
  }
)

/** Loads the Create modal after startup settles so Cmd+N renders without suspending or stranding on stale chunks. */
export function usePreloadNewWorkspaceComposerModal(): void {
  usePreloadAfterInputQuiet(NewWorkspaceComposerModal.preload)
}
