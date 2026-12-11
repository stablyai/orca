export const loadReconcileTabModels = () => import('./reconcile-hydrated-workspace-tab-models')

export const loadStrandedEditorDraftRecovery = () =>
  import('@/components/editor/model-lifetime/retention/stranded-editor-draft-recovery')

export const loadStartupSshRestore = () =>
  Promise.all([
    import('../../startup/active-workspace-ssh-targets'),
    import('../../startup/startup-ssh-connection-restore')
  ])

export const loadCodexStalePaneSweep = () =>
  import('../../lib/agent-session/accounts/codex/codex-stale-pane-sweep')

export const loadDegradedStartupRecovery = () => import('../../startup/startup-degraded-recovery')
