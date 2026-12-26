import { prefixRpcMethodGroup, type LazyRpcMethodGroup } from '../lazy-rpc-method-group'

export const LAZY_HOST_RPC_METHOD_GROUPS = [
  prefixRpcMethodGroup(
    [],
    async () => (await import('./workspace-space/space-reclaim-methods')).SPACE_RECLAIM_METHODS,
    { exactNames: ['workspaceSpace.reclaimScan', 'workspaceSpace.reclaimApply'] }
  ),
  prefixRpcMethodGroup(
    [],
    async () => (await import('./host-management/desktop-window')).DESKTOP_WINDOW_METHODS,
    { exactNames: ['desktop.openWindowInBackground', 'desktop.openMobilePairing'] }
  ),
  prefixRpcMethodGroup(
    ['agentHooks.'],
    async () => (await import('./agent-hooks/agent-hooks')).AGENT_HOOK_METHODS
  ),
  prefixRpcMethodGroup(
    [],
    async () => (await import('./host-management/host-capabilities')).HOST_CAPABILITY_METHODS,
    {
      exactNames: [
        'host.platform',
        'host.wsl.isAvailable',
        'host.wsl.listDistros',
        'host.pwsh.isAvailable',
        'host.gitBash.isAvailable'
      ]
    }
  ),
  prefixRpcMethodGroup(
    [],
    async () =>
      (await import('./client-events/runtime-client-capabilities'))
        .RUNTIME_CLIENT_CAPABILITY_METHODS,
    { exactNames: ['runtime.clientCapabilities.update'] }
  ),
  prefixRpcMethodGroup(
    [],
    async () => (await import('./sidebar-inputs/sidebar-repo-icons')).SIDEBAR_REPO_ICON_METHODS,
    { exactNames: ['sidebarInputs.repoIcons'] }
  ),
  prefixRpcMethodGroup(
    [],
    async () =>
      (await import('./workspaces/workspace-cleanup-scan-method')).WORKSPACE_CLEANUP_SCAN_METHODS,
    {
      exactNames: [
        'workspaceCleanup.scan',
        'workspaceCleanup.scanStream',
        'workspaceCleanup.getCachedScan'
      ],
      streamingNames: ['workspaceCleanup.scanStream']
    }
  ),
  prefixRpcMethodGroup(
    [],
    async () => (await import('./workspaces/workspace-space-methods')).WORKSPACE_SPACE_METHODS,
    {
      exactNames: [
        'workspaceSpace.analyze',
        'workspaceSpace.analyzeStream',
        'workspaceSpace.cancel',
        'workspaceSpace.getCachedAnalysis',
        'workspaceSpace.getAnalysisPage'
      ],
      streamingNames: ['workspaceSpace.analyzeStream']
    }
  )
] as const satisfies readonly LazyRpcMethodGroup[]
