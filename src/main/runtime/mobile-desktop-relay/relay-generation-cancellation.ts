import { CANCELED_GENERATION_RESULT } from '../../text-generation/execution/source-control-generation-lanes'
import { relayedSourceControlGenerationOperation } from './relayed-generation-operation'
import type { RelayedPhoneReplies } from './relayed-phone-replies'

const CANCEL_GENERATION_OPERATIONS_BY_METHOD = new Map<string, 'commitMessage' | 'pullRequest'>([
  ['git.cancelGenerateCommitMessage', 'commitMessage'],
  ['git.cancelGeneratePullRequestFields', 'pullRequest']
])

export type PendingRelayedGeneration = {
  readonly requestId: string
  readonly key: string
  readonly abortController: AbortController
  canceled: boolean
  readonly replyCanceled: () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function relayedSourceControlGenerationCancelOperation(
  method: string
): 'commitMessage' | 'pullRequest' | undefined {
  return CANCEL_GENERATION_OPERATIONS_BY_METHOD.get(method)
}

export function relayedGenerationWorktreeKey(
  operation: 'commitMessage' | 'pullRequest',
  frame: string
): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(frame)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !isRecord(parsed.params)) {
    return null
  }
  const worktree = parsed.params.worktree
  return typeof worktree === 'string' && worktree.length > 0 ? `${operation}\0${worktree}` : null
}

/** Tracks relayed generation requests still awaiting link open or preflight so matching mobile cancels abort them before forwarding. */
export class PendingRelayedGenerationRegistry {
  private readonly entriesByKey = new Map<string, Set<PendingRelayedGeneration>>()

  track(entry: PendingRelayedGeneration): void {
    let entries = this.entriesByKey.get(entry.key)
    if (!entries) {
      entries = new Set()
      this.entriesByKey.set(entry.key, entries)
    }
    entries.add(entry)
  }

  clear(entry: PendingRelayedGeneration): void {
    const entries = this.entriesByKey.get(entry.key)
    if (!entries) {
      return
    }
    entries.delete(entry)
    if (entries.size === 0) {
      this.entriesByKey.delete(entry.key)
    }
  }

  cancelByKey(key: string): number {
    const entries = this.entriesByKey.get(key)
    if (!entries) {
      return 0
    }
    this.entriesByKey.delete(key)
    let canceledCount = 0
    for (const entry of entries) {
      if (entry.canceled) {
        continue
      }
      entry.canceled = true
      canceledCount += 1
      entry.abortController.abort()
      entry.replyCanceled()
    }
    return canceledCount
  }

  abortAll(): void {
    for (const entries of this.entriesByKey.values()) {
      for (const entry of entries) {
        entry.abortController.abort()
      }
    }
    this.entriesByKey.clear()
  }
}

export function applyRelayedGenerationCancellation(args: {
  registry: PendingRelayedGenerationRegistry
  replies: RelayedPhoneReplies
  request: { id: string; method: string }
  frame: string
  isCurrent: () => boolean
  replyPhone: (frame: string, method?: string) => void
}): PendingRelayedGeneration | null {
  const cancelOperation = relayedSourceControlGenerationCancelOperation(args.request.method)
  if (cancelOperation) {
    const cancelKey = relayedGenerationWorktreeKey(cancelOperation, args.frame)
    if (cancelKey) {
      args.registry.cancelByKey(cancelKey)
    }
    return null
  }
  const generationOperation = relayedSourceControlGenerationOperation(args.request.method)
  const generationKey = generationOperation
    ? relayedGenerationWorktreeKey(generationOperation, args.frame)
    : null
  if (!generationKey) {
    return null
  }
  const pending: PendingRelayedGeneration = {
    requestId: args.request.id,
    key: generationKey,
    abortController: new AbortController(),
    canceled: false,
    replyCanceled: () => {
      if (!args.isCurrent()) {
        return
      }
      const reply = args.replies.text(
        JSON.stringify({
          id: args.request.id,
          ok: true,
          result: CANCELED_GENERATION_RESULT,
          _meta: { runtimeId: null }
        })
      )
      if (reply) {
        args.replyPhone(reply.frame, reply.method)
      }
    }
  }
  args.registry.track(pending)
  return pending
}
