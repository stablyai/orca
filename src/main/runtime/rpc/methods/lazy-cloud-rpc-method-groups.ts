import { prefixRpcMethodGroup as group, type LazyRpcMethodGroup } from '../lazy-rpc-method-group'

/** Orca Cloud's RPC methods, loaded on first use like the rest. Listed ahead of the shared groups:
 *  the first matching group serves a name, so `files.statMany` must precede `files.`. */
export const LAZY_CLOUD_RPC_METHOD_GROUPS: readonly LazyRpcMethodGroup[] = [
  group([], async () => (await import('./files/files-stat-many-methods')).FILE_STAT_MANY_METHODS, {
    exactNames: ['files.statMany']
  }),
  group(
    [],
    async () => (await import('./orcad/orcad-work-verdict-method')).ORCAD_WORK_VERDICT_METHODS,
    { exactNames: ['orcad.workVerdict'] }
  ),
  group(
    [],
    async () => (await import('./orcad/orcad-disk-usage-method')).ORCAD_DISK_USAGE_METHODS,
    { exactNames: ['orcad.diskUsage'] }
  ),
  group(
    ['agentConfig.'],
    async () => (await import('./agent-config/agent-mcp-sync-method')).AGENT_CONFIG_METHODS
  ),
  group(
    ['orcaCloud.'],
    async () =>
      (await import('./orca-cloud/orca-cloud-device-enrollment'))
        .ORCA_CLOUD_DEVICE_ENROLLMENT_METHODS
  ),
  group([], async () => (await import('./secrets/secret-requests')).SECRET_REQUEST_METHODS, {
    exactNames: [
      'secrets.request',
      'secrets.requestStatus',
      'secrets.touchRequest',
      'secrets.resolveRequest'
    ]
  }),
  group([], async () => (await import('./secrets/secret-list')).SECRET_LIST_METHODS, {
    exactNames: ['secrets.list']
  }),
  group(
    ['localCommands.'],
    async () => (await import('./local-commands/local-command-methods')).LOCAL_COMMAND_METHODS,
    { streamingNames: ['localCommands.attach'] }
  ),
  group(
    ['cloudSsh.'],
    async () => (await import('./cloud-ssh/cloud-ssh-methods')).CLOUD_SSH_METHODS
  ),
  group(
    ['cloudEnvironment.'],
    async () =>
      (await import('./cloud-environments/cloud-environments')).CLOUD_ENVIRONMENT_METHODS_RPC
  )
]
