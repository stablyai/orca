import { prefixRpcMethodGroup as group, type LazyRpcMethodGroup } from '../lazy-rpc-method-group'
import { loadOrchestrationDbClass } from '../../orchestration/db/orchestration-db-class'

export const LAZY_REPOSITORY_RPC_METHOD_GROUPS = [
  group(['accounts.'], async () => {
    const [
      { ACCOUNT_METHODS },
      { ANTIGRAVITY_ACCOUNT_METHODS },
      { USAGE_CREDENTIAL_METHODS },
      { ENDPOINT_PROFILE_METHODS }
    ] = await Promise.all([
      import('./accounts/accounts'),
      import('./accounts/antigravity-accounts'),
      import('./accounts/usage-credentials'),
      import('./accounts/endpoint-profiles')
    ])
    return [
      ...ACCOUNT_METHODS,
      ...ANTIGRAVITY_ACCOUNT_METHODS,
      ...USAGE_CREDENTIAL_METHODS,
      ...ENDPOINT_PROFILE_METHODS
    ]
  }),
  group(['orcaAccount.'], async () => (await import('./orca-account')).ORCA_ACCOUNT_METHODS),
  group(['github.'], async () => (await import('./source-control/github/github')).GITHUB_METHODS),
  group(['stats.'], async () => (await import('./host-management/stats')).STATS_METHODS),
  group(
    ['usage.'],
    async () => (await import('./host-management/usage-analytics')).USAGE_ANALYTICS_METHODS
  ),
  group(['pairedServerAsks.'], async () => {
    const [{ PAIRED_SERVER_ASKS_METHODS }] = await Promise.all([
      import('./paired-server-asks/paired-server-asks-methods'),
      loadOrchestrationDbClass()
    ])
    return PAIRED_SERVER_ASKS_METHODS
  }),
  group(['reference.'], async () => (await import('./reference/reference')).REFERENCE_METHODS),
  group(
    [],
    async () => (await import('./workspaces/worktree-archive-methods')).WORKTREE_ARCHIVE_METHODS,
    { exactNames: ['worktree.archive', 'worktree.restore'] }
  ),
  group(
    ['orcad.migration.'],
    async () => (await import('./orcad/orcad-migration')).ORCAD_MIGRATION_METHODS
  ),
  group([], async () => (await import('./files/files-list-method')).FILES_LIST_METHODS, {
    exactNames: ['files.list']
  }),
  group(['files.'], async () => (await import('./files/files')).FILE_METHODS),
  group(['git.'], async () => (await import('./source-control/git/git')).GIT_METHODS),
  group(['clipboard.'], async () => (await import('./clipboard/clipboard')).CLIPBOARD_METHODS)
] as const satisfies readonly LazyRpcMethodGroup[]
