import { prefixRpcMethodGroup as group, type LazyRpcMethodGroup } from '../lazy-rpc-method-group'
import { loadOrchestrationDbClass } from '../../orchestration/db/orchestration-db-class'
import { ACCOUNT_STREAMING_METHOD_NAMES } from './accounts/account-streaming-method-names'

export const LAZY_REPOSITORY_RPC_METHOD_GROUPS = [
  group(
    ['accounts.'],
    async () => {
      const [{ ACCOUNT_METHODS }, { ANTIGRAVITY_ACCOUNT_METHODS }, { USAGE_CREDENTIAL_METHODS }] =
        await Promise.all([
          import('./accounts/accounts'),
          import('./accounts/antigravity-accounts'),
          import('./accounts/usage-credentials')
        ])
      return [...ACCOUNT_METHODS, ...ANTIGRAVITY_ACCOUNT_METHODS, ...USAGE_CREDENTIAL_METHODS]
    },
    { streamingNames: ACCOUNT_STREAMING_METHOD_NAMES }
  ),
  group(['orcaAccount.'], async () => (await import('./orca-account')).ORCA_ACCOUNT_METHODS, {
    streamingNames: ['orcaAccount.subscribe']
  }),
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
  group(
    ['secretRequests.'],
    async () => (await import('./secret-requests/secret-request-methods')).SECRET_REQUEST_METHODS,
    { streamingNames: ['secretRequests.subscribe'] }
  ),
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
  group(['files.'], async () => (await import('./files/files')).FILE_METHODS, {
    streamingNames: ['files.watch']
  }),
  group(['git.'], async () => (await import('./source-control/git/git')).GIT_METHODS),
  group(['clipboard.'], async () => (await import('./clipboard/clipboard')).CLIPBOARD_METHODS)
] as const satisfies readonly LazyRpcMethodGroup[]
