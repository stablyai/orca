import type { HandlerGroup } from '../dispatch/handler-group-manifest'

// Split from handler-group-manifest.ts to keep it under the max-lines limit.
export const SERVE_PAIRING_HANDLER_GROUPS: readonly HandlerGroup[] = [
  {
    name: 'serve-restore',
    keys: ['serve restore resume'],
    load: async () => (await import('./serve-restore.js')).SERVE_RESTORE_HANDLERS
  },
  {
    name: 'pair',
    keys: ['pair', 'pair mobile', 'pair devices', 'pair revoke'],
    load: async () => (await import('./pair.js')).PAIR_HANDLERS
  },
  {
    name: 'worker-join',
    keys: [
      'join',
      'leave',
      'orchestration join-links',
      'orchestration joined-workers',
      'orchestration worker-image',
      'orchestration worker-image-set',
      'orchestration worker-chart-set'
    ],
    load: async () =>
      (await import('../orchestration/hosts/worker-join-handlers.js')).WORKER_JOIN_HANDLERS
  }
]
