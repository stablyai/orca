import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'

export const NewWorkspaceComposerModal = lazyWithPreload(
  () => import('./NewWorkspaceComposerModal'),
  {
    reloadKey: 'modal.new-workspace-composer',
    canRecover: () => useAppStore.getState().activeModal === 'new-workspace-composer'
  }
)
