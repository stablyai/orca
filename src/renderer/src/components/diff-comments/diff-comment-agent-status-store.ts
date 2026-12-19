import { useEffect, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { getRuntimeGitHistory } from '@/runtime/source-control/git/runtime-git-status-client'
import { getRuntimeGitCommitCompare } from '@/runtime/source-control/git/runtime-git-diff-client'
import { resolveDeleteTargetGitContext } from '../sidebar/workspace-actions/deletion/use-delete-worktree-status-hydration'
import type { DiffComment } from '../../../../shared/file-review/diff-comment-types'

export type AgentStatusTarget = {
  factory: NonNullable<DiffComment['factory']>
  filePath: string
  worktreeId: string
}

export type AgentStatus = {
  reply?: { sender: string; text: string }
  fix?: { commitId: string; shortId: string; subject: string }
}

const POLL_MS = 15_000
const EMPTY: AgentStatus = {}
const targets = new Map<string, { target: AgentStatusTarget; count: number }>()
const statuses = new Map<string, AgentStatus>()
const listeners = new Set<() => void>()
let stopPolling: (() => void) | null = null
let polling = false

function update(messageId: string, patch: AgentStatus): void {
  const previous = statuses.get(messageId) ?? EMPTY
  const next = { ...previous, ...patch }
  if (JSON.stringify(next) === JSON.stringify(previous)) {
    return
  }
  statuses.set(messageId, next)
  listeners.forEach((listener) => listener())
}

function isReply(value: unknown): value is { replyTo: string; sender: string; text: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'replyTo' in value &&
    typeof value.replyTo === 'string' &&
    'sender' in value &&
    typeof value.sender === 'string' &&
    'text' in value &&
    typeof value.text === 'string'
  )
}

async function pollReplies(ids: string[]): Promise<void> {
  const result = await window.api.plugins.invokeCommand({
    pluginKey: 'quibo.quibo-factory',
    commandId: 'send-diff-comment',
    args: { op: 'replies', ids }
  })
  if (typeof result !== 'object' || result === null || !('replies' in result)) {
    return
  }
  if (!Array.isArray(result.replies)) {
    return
  }
  // Sorted oldest first, so the latest reply wins.
  for (const reply of result.replies.filter(isReply)) {
    update(reply.replyTo, { reply: { sender: reply.sender, text: reply.text } })
  }
}

async function findFixCommit({ factory, filePath, worktreeId }: AgentStatusTarget): Promise<void> {
  const state = useAppStore.getState()
  const worktree = state.getKnownWorktreeById(worktreeId)
  const context = worktree ? resolveDeleteTargetGitContext(worktree, state.repos) : null
  if (!context) {
    return
  }
  const { items } = await getRuntimeGitHistory(context, { limit: 30 })
  // Commit timestamps have second precision.
  const later = items
    .filter((item) => (item.timestamp ?? 0) >= factory.sentAt - 1000)
    .toReversed()
    .slice(0, 10)
  for (const item of later) {
    const { entries } = await getRuntimeGitCommitCompare(context, item.id)
    if (entries.some((entry) => entry.path === filePath)) {
      update(factory.messageId, {
        fix: {
          commitId: item.id,
          shortId: item.displayId ?? item.id.slice(0, 7),
          subject: item.subject
        }
      })
      return
    }
  }
}

async function poll(): Promise<void> {
  if (polling || targets.size === 0) {
    return
  }
  polling = true
  try {
    await pollReplies([...targets.keys()]).catch(() => {})
    for (const { target } of targets.values()) {
      if (!statuses.get(target.factory.messageId)?.fix) {
        await findFixCommit(target).catch(() => {})
      }
    }
  } finally {
    polling = false
  }
}

function watch(target: AgentStatusTarget): () => void {
  const id = target.factory.messageId
  const entry = targets.get(id) ?? { target, count: 0 }
  entry.count += 1
  targets.set(id, entry)
  stopPolling ??= installWindowVisibilityInterval({ run: () => void poll(), intervalMs: POLL_MS })
  // Deferred so cards mounted together share one request.
  setTimeout(() => void poll(), 0)
  return () => {
    entry.count -= 1
    if (entry.count === 0) {
      targets.delete(id)
    }
    if (targets.size === 0) {
      stopPolling?.()
      stopPolling = null
    }
  }
}

export async function openFixCommit(
  worktreeId: string,
  fix: NonNullable<AgentStatus['fix']>
): Promise<string | null> {
  const state = useAppStore.getState()
  const worktree = state.getKnownWorktreeById(worktreeId)
  const context = worktree ? resolveDeleteTargetGitContext(worktree, state.repos) : null
  if (!context?.worktreeId) {
    return ''
  }
  try {
    const result = await getRuntimeGitCommitCompare(context, fix.commitId)
    if (result.summary.status !== 'ready') {
      return result.summary.errorMessage ?? ''
    }
    state.openCommitAllDiffs(
      context.worktreeId,
      context.worktreePath,
      result.summary,
      result.entries,
      fix.subject
    )
    return null
  } catch (error) {
    return error instanceof Error ? error.message : ''
  }
}

export function useAgentStatus({ factory, filePath, worktreeId }: AgentStatusTarget): AgentStatus {
  const { messageId, to, sentAt } = factory
  useEffect(
    () => watch({ factory: { messageId, to, sentAt }, filePath, worktreeId }),
    [messageId, to, sentAt, filePath, worktreeId]
  )
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => statuses.get(messageId) ?? EMPTY
  )
}
