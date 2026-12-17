import type * as WorktreeActivation from './worktree-activation'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

export type Activation = Pick<
  typeof WorktreeActivation,
  'activateAndRevealWorkspace' | 'activateAndRevealWorktree' | 'activateWorktreeFromSidebar'
>

let activation: Activation | undefined
let pending: Promise<Activation> | undefined

export function registerLoadedWorktreeActivation(loaded: Activation): void {
  activation = loaded
}

export function loadWorktreeActivation(): Promise<Activation> {
  if (activation && !pending) {
    return Promise.resolve(activation)
  }
  pending ??= loadChunkWithRetry(() => import('./worktree-activation'), {
    reloadKey: 'worktree-activation'
  }).then(
    (module) => {
      pending = undefined
      return (activation = module)
    },
    (error: unknown) => {
      pending = undefined
      throw error
    }
  )
  return pending
}

export function withWorktreeActivation(
  run: (loaded: Activation) => void,
  onFailure?: () => void
): void {
  if (activation && !pending) {
    run(activation)
    return
  }
  void loadWorktreeActivation().then(run, (error: unknown) => {
    onFailure?.()
    console.error('[workspace] Failed to load activation', error)
  })
}

// Ownership may have moved again while loading. Reconcile against the latest claims before opening.
export function createOwnershipActivation(
  unsubs: (() => void)[],
  reconcile: () => void
): (...args: Parameters<Activation['activateAndRevealWorkspace']>) => void {
  let disposed = false
  let waiting = false
  unsubs.push(() => {
    disposed = true
  })
  return (...args) => {
    if (disposed || waiting) {
      return
    }
    if (activation && !pending) {
      activation.activateAndRevealWorkspace(...args)
      return
    }
    waiting = true
    withWorktreeActivation(
      () => {
        waiting = false
        if (!disposed) {
          reconcile()
        }
      },
      () => {
        waiting = false
      }
    )
  }
}
