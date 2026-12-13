import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

export const WorktreeJumpPalette = lazyWithPreload(() => import('./WorktreeJumpPalette'))
