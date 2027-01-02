import { lazyWithLocalRetry } from '@/app-shell/startup/lazy-with-retry'

export const LazyEditorFileTabContextMenu = lazyWithLocalRetry(
  () => import('./EditorFileTabContextMenu').then((m) => ({ default: m.EditorFileTabContextMenu })),
  { reloadKey: 'editor-file-tab-context-menu' }
)
