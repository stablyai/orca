import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'

export const LazyPluginDialogs = {
  Development: lazyWithRetry(() =>
    import('./PluginDevelopmentDialog').then((m) => ({ default: m.PluginDevelopmentDialog }))
  ),
  Install: lazyWithRetry(() =>
    import('./PluginInstallDialog').then((m) => ({ default: m.PluginInstallDialog }))
  ),
  Remove: lazyWithRetry(() =>
    import('./PluginRemoveDialog').then((m) => ({ default: m.PluginRemoveDialog }))
  ),
  Rollback: lazyWithRetry(() =>
    import('./PluginRollbackDialog').then((m) => ({ default: m.PluginRollbackDialog }))
  )
}
