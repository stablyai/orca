/**
 * Only pre-dispatch failure proves no spawn occurred; rethrow the original error.
 * Track per launch because concurrent creates may reject with the same error object.
 */
export type TerminalSpawnDispatch = {
  onPtySpawnDispatched: () => void
  rethrow: (error: unknown) => never
  failedBeforeDispatch: (error: unknown) => boolean
}

export function trackTerminalSpawnDispatch(): TerminalSpawnDispatch {
  let dispatched = false
  let notStarted: { error: unknown } | undefined
  return {
    onPtySpawnDispatched: () => {
      dispatched = true
    },
    rethrow: (error) => {
      if (!dispatched) {
        notStarted = { error }
      }
      throw error
    },
    failedBeforeDispatch: (error) =>
      !dispatched && notStarted !== undefined && notStarted.error === error
  }
}

/** Per launch: a worktree create that failed with nothing left on disk, so no agent ran either. */
export type WorktreeCreateRefusal = {
  onCheckoutLeft: () => void
  rethrow: (error: unknown) => never
  refused: (error: unknown) => boolean
}

export function trackWorktreeCreateRefusal(): WorktreeCreateRefusal {
  let checkoutLeft = false
  let refusal: { error: unknown } | undefined
  return {
    onCheckoutLeft: () => {
      checkoutLeft = true
    },
    rethrow: (error) => {
      if (!checkoutLeft) {
        refusal = { error }
      }
      throw error
    },
    refused: (error) => refusal !== undefined && refusal.error === error
  }
}
