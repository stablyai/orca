import type * as WorktreeActivation from './worktree-activation'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

export type Activation = Pick<
  typeof WorktreeActivation,
  'activateAndRevealWorkspace' | 'activateAndRevealWorktree' | 'activateWorktreeFromSidebar'
>

let activation: Activation | undefined
let pending: Promise<Activation> | undefined
const consumers: (() => boolean)[] = []

export function registerLoadedWorktreeActivation(loaded: Activation): void {
  activation = loaded
}

export function loadWorktreeActivation(isCurrent?: () => boolean): Promise<Activation> {
  if (activation && !pending) {
    return Promise.resolve(activation)
  }
  if (isCurrent) {
    consumers.push(isCurrent)
  }
  pending ??= loadChunkWithRetry(() => import('./worktree-activation'), {
    reloadKey: 'worktree-activation',
    canRecover: () => consumers.some((needed) => needed())
  })
    .then((module) => (activation = module))
    .finally(() => {
      consumers.length = 0
      pending = undefined
    })
  return pending
}

export function withWorktreeActivation(
  run: (loaded: Activation) => void,
  isCurrent: () => boolean,
  onSettled?: () => void
): void {
  const commit = (loaded: Activation) => {
    onSettled?.()
    if (isCurrent()) {
      run(loaded)
    }
  }
  if (activation && !pending) {
    commit(activation)
    return
  }
  void loadWorktreeActivation(isCurrent).then(commit, (error: unknown) => {
    onSettled?.()
    if (isCurrent()) {
      console.error('[workspace] Failed to load activation', error)
    }
  })
}

// Ownership may have moved again while loading. Reconcile against the latest claims before opening.
export function createOwnershipActivation(
  unsubs: (() => void)[],
  reconcile: () => void,
  needsActivation: () => boolean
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
      reconcile,
      () => !disposed && needsActivation(),
      () => {
        waiting = false
      }
    )
  }
}
