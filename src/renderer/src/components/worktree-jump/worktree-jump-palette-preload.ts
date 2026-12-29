import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'

export const WorktreeJumpPalette = lazyWithPreload(() => import('./WorktreeJumpPalette'), {
  reloadKey: 'modal.worktree-palette',
  canRecover: () => useAppStore.getState().activeModal === 'worktree-palette'
})
