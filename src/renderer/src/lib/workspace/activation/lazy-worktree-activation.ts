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
  const loaded = loadedWorktreeActivation()
  if (loaded) {
    return Promise.resolve(loaded)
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
  const loaded = loadedWorktreeActivation()
  if (loaded) {
    commit(loaded)
    return
  }
  void loadWorktreeActivation(isCurrent).then(commit, (error: unknown) => {
    onSettled?.()
    if (isCurrent()) {
      console.error('[workspace] Failed to load activation', error)
    }
  })
}

export function loadedWorktreeActivation(): Activation | undefined {
  return pending ? undefined : activation
}
