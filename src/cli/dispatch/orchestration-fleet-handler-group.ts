import type { HandlerGroup } from './handler-group-manifest'

/** Fleet commands (leases, host registry, jobs, pools), loaded on their own. */
export const ORCHESTRATION_FLEET_HANDLER_GROUP: HandlerGroup = {
  name: 'orchestration-fleet',
  keys: [
    'orchestration server-list',
    'orchestration server-lost',
    'orchestration server-away',
    'orchestration server-back',
    'orchestration server-left',
    'orchestration lease-resolve',
    'orchestration host-list',
    'orchestration host-set',
    'orchestration host-role',
    'orchestration host-remove',
    'orchestration host-repo-link',
    'orchestration host-repo-links',
    'orchestration job-start',
    'orchestration job-show',
    'orchestration job-list',
    'orchestration share',
    'orchestration send-files',
    'orchestration transfers',
    'orchestration pool-set',
    'orchestration pool-list',
    'orchestration pool-remove',
    'orchestration project-limit',
    'orchestration project-limits',
    'orchestration fleet on',
    'orchestration fleet off',
    'orchestration fleet-page on',
    'orchestration fleet-page off',
    'orchestration fleet computer-use on',
    'orchestration fleet computer-use off'
  ],
  load: async () =>
    (await import('../orchestration/fleet-handlers.js')).ORCHESTRATION_FLEET_HANDLERS
}

/** Worker logins for agents a coordinator places on this host. */
const ACCOUNT_WORKER_LOGIN_HANDLER_GROUP: HandlerGroup = {
  name: 'account-worker-login',
  keys: ['account worker-login set', 'account worker-login clear', 'account worker-login list'],
  load: async () => (await import('../accounts/worker-login-commands.js')).WORKER_LOGIN_HANDLERS
}

/** Every fleet command group, spread into the manifest as one entry. */
export const FLEET_HANDLER_GROUPS: readonly HandlerGroup[] = [
  ACCOUNT_WORKER_LOGIN_HANDLER_GROUP,
  ORCHESTRATION_FLEET_HANDLER_GROUP
]
