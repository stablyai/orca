import type { ComputerBatchApprovalRequest } from '#shared/computer/computer-batch-types'
import type { ComputerBatchApprovals } from './computer-batch-approvals'

/** A question as shown to the user. `id` ties an answer to the question it was given to. */
export type ComputerBatchApprovalQuestion = { id: number; app: ComputerBatchApprovalRequest }

type Pending = ComputerBatchApprovalQuestion & {
  askedAt: number
  /** Allow was pressed and the approval is being stored. */
  allowed: boolean
  settle: (allow: boolean) => void
}

/** One open question to the user about one app. Only `answer(id, true)` stores an approval. */
export type ComputerBatchApprovalPrompt = {
  /** Resolves false when the user declines, stops, or does not answer in time. */
  ask(app: ComputerBatchApprovalRequest): Promise<boolean>
  /** The user's own answer in Orca's prompt. True when question `id` was open and this answered it. */
  answer(id: number, allow: boolean): boolean
  /** Ends an open question as "no". True when one was open. */
  cancel(): boolean
  pending(): ComputerBatchApprovalRequest | null
}

export function createComputerBatchApprovalPrompt(options: {
  approvals: Pick<ComputerBatchApprovals, 'grant'>
  timeoutMs: number
  /** An Allow sooner than this after the question appeared is a click that was already on its way to something else. */
  minAnswerMs: number
  onChange: (pending: ComputerBatchApprovalQuestion | null) => void
  now?: () => number
}): ComputerBatchApprovalPrompt {
  const now = options.now ?? (() => performance.now())
  let pending: Pending | null = null
  let lastId = 0

  // Why by identity: a question that already ended must not close the one asked after it.
  const settle = (open: Pending | null, allow: boolean): boolean => {
    if (!open || pending !== open) {
      return false
    }
    pending = null
    options.onChange(null)
    open.settle(allow)
    return true
  }

  return {
    ask(app) {
      settle(pending, false)
      return new Promise((resolve) => {
        const open: Pending = {
          id: ++lastId,
          app,
          askedAt: now(),
          allowed: false,
          settle: (allow) => {
            clearTimeout(timer)
            resolve(allow)
          }
        }
        const timer = setTimeout(() => settle(open, false), options.timeoutMs)
        pending = open
        options.onChange({ id: open.id, app })
      })
    },
    answer(id, allow) {
      const open = pending
      // A second answer cannot change the first one.
      if (!open || open.id !== id || open.allowed) {
        return false
      }
      if (!allow) {
        return settle(open, false)
      }
      if (now() - open.askedAt < options.minAnswerMs) {
        return false
      }
      open.allowed = true
      // Why here: this is the only place an approval is stored, and only the prompt's own button reaches it.
      // Why as the store's commit: a stop or the timeout that ends the question first leaves nothing stored,
      // and no batch can read the approval before this question has been answered with it.
      void options.approvals
        .grant(open.app, () => settle(open, true))
        .catch(() => settle(open, false))
      return true
    },
    cancel: () => settle(pending, false),
    pending: () => pending?.app ?? null
  }
}
