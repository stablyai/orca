import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { usePreloadAfterInputQuiet } from '@/app-shell/startup/use-preload-after-input-quiet'
import { useAppStore } from '@/store/index'

export const WorktreeJumpPalette = lazyWithPreload(() => import('./WorktreeJumpPalette'))

/** Loads the Cmd+J palette after startup settles once the profile has git repos to jump between. */
export function usePreloadWorktreeJumpPalette(): void {
  const enabled = useAppStore((s) => s.repos.some((repo) => repo.kind !== 'folder'))
  usePreloadAfterInputQuiet(WorktreeJumpPalette.preload, enabled)
}
