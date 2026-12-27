import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const WORKTREE_HANDLER_GROUPS: readonly HandlerGroup[] = [
  {
    name: 'worktree',
    keys: [
      'worktree ps',
      'worktree list',
      'worktree show',
      'worktree current',
      'worktree create',
      'worktree set',
      'worktree rm'
    ],
    load: async () => (await import('./worktree.js')).WORKTREE_HANDLERS
  },
  {
    name: 'worktree-checkpoint',
    keys: ['worktree checkpoint get', 'worktree checkpoint set', 'worktree checkpoint history'],
    load: async () => (await import('./worktree-checkpoint.js')).CHECKPOINT_HANDLERS
  },
  {
    name: 'worktree-activate',
    keys: ['worktree activate'],
    load: async () => (await import('./worktree-activate.js')).WORKTREE_ACTIVATE_HANDLERS
  },
  {
    name: 'workspace-cleanup',
    keys: ['workspace cleanup preview', 'workspace cleanup run', 'workspace cleanup report'],
    load: async () => (await import('./workspace-cleanup.js')).WORKSPACE_CLEANUP_HANDLERS
  },
  {
    name: 'workspace-cleanup-rules',
    keys: ['workspace cleanup rules', 'workspace cleanup rules set'],
    load: async () => (await import('./workspace-cleanup-rules.js')).WORKSPACE_CLEANUP_RULE_HANDLERS
  }
]
