import type * as WorktreeActivation from './worktree-activation'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

type Activation = Pick<
  typeof WorktreeActivation,
  'activateAndRevealWorkspace' | 'activateAndRevealWorktree' | 'activateWorktreeFromSidebar'
>

let activation: Activation | undefined
let pending: Promise<Activation> | undefined

// IPC and the full workspace list also load activation. Keep their keyboard and reveal paths synchronous.
export function registerLoadedWorktreeActivation(loaded: Activation): void {
  activation = loaded
}

export function withWorktreeActivation(run: (loaded: Activation) => void): void {
  if (activation) {
    run(activation)
    return
  }
  // A second shortcut during the first fetch must wait on the same import, including retries.
  pending ??= loadChunkWithRetry(() => import('./worktree-activation'), {
    reloadKey: 'worktree-activation',
    canRecover: () => false
  }).finally(() => {
    pending = undefined
  })
  void pending.then(run, (error: unknown) =>
    console.error('[workspace] Failed to load activation', error)
  )
}
