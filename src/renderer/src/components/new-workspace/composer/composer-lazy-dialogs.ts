import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'

export const DirectWorkItemSetupDialog = lazyWithRetry(
  () =>
    import('../setup/DirectWorkItemSetupDialog').then((module) => ({
      default: module.DirectWorkItemSetupDialog
    })),
  { reloadKey: 'composer-direct-work-item-setup' }
)

export const AgentSettingsDialog = lazyWithRetry(
  () => import('@/components/agent/settings-dialog/AgentSettingsDialog'),
  { reloadKey: 'composer-agent-settings' }
)

// Keep Add Project’s clone/SSH machinery outside the composer entry render, matching App loading.
export const ComposerAddProjectDialog = lazyWithRetry(() => import('./ComposerAddProjectDialog'), {
  reloadKey: 'composer-add-repo'
})
