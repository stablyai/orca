import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'

export const LazyAgentSessionContinuationDialog = lazyWithRetry(() =>
  import('./AgentSessionContinuationDialog').then((m) => ({
    default: m.AgentSessionContinuationDialog
  }))
)
