import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

export const WorktreeTitleInlineRenameEditor = lazyWithPreload(
  () =>
    import('./WorktreeTitleInlineRenameEditor').then((module) => ({
      default: module.WorktreeTitleInlineRenameEditor
    })),
  { localRetry: true }
)
