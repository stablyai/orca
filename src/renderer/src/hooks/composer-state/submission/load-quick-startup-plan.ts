import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

// Startup planning loads on Create; a failed load reports like any create error.
export const loadQuickStartupPlan = () =>
  loadChunkWithRetry(() => import('./quick-startup-plan'), {
    reloadKey: 'quick-startup-plan',
    canRecover: () => false
  })
