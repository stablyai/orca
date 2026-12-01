// Runtime Git answers → the shapes a plugin reads. Kept out of the binding module so its
// message-handling code stays within the file-size gate.

import {
  PLUGIN_GIT_AUTHOR_MAX_LENGTH,
  PLUGIN_GIT_SUBJECT_MAX_LENGTH
} from '../../../../shared/plugins/workers/plugin-host-api-git'

/** The parts of each runtime answer the projections read; anything else is dropped. */
export type RuntimeHistoryAnswer = {
  items: {
    id: string
    parentIds: string[]
    subject: string
    author?: string
    timestamp?: number
    statistics?: { files: number; insertions: number; deletions: number }
    references?: { name?: string }[]
  }[]
  hasMore: boolean
}
export type RuntimeRefsAnswer = {
  id?: string
  name: string
  revision?: string
  category?: string
  worktreePath?: string
}[]
export type RuntimeStatusAnswer = {
  entries: {
    path: string
    status: string
    area: string
    oldPath?: string
    added?: number
    removed?: number
  }[]
  head?: string
  branch?: string
  upstreamStatus?: {
    hasUpstream: boolean
    upstreamName?: string
    ahead: number
    behind: number
  }
}

/**
 * The refs a plugin sees: a `worktree` flag instead of the checkout's path, so a plugin learns
 * that some worktree holds the ref without learning where it lives on the host.
 */
export function projectGitRefsAnswer(answer: RuntimeRefsAnswer) {
  return {
    refs: answer.map((ref) => ({
      id: ref.id ?? ref.name,
      name: ref.name,
      revision: ref.revision ?? null,
      category: ref.category ?? null,
      worktree: (ref.worktreePath ?? null) !== null
    }))
  }
}

/** Maps one runtime history page to the plugin answer; statistics are null when the host read none. */
export function projectGitHistoryAnswer(answer: RuntimeHistoryAnswer) {
  return {
    commits: answer.items.map((item) => ({
      sha: item.id,
      parents: item.parentIds,
      // An author longer than the result accepts would fail the whole page's check, so it is cut here.
      author:
        typeof item.author === 'string' ? item.author.slice(0, PLUGIN_GIT_AUTHOR_MAX_LENGTH) : null,
      timestamp: item.timestamp ?? null,
      // A subject longer than the result accepts would fail the whole page's check, so it is cut here.
      subject: item.subject.slice(0, PLUGIN_GIT_SUBJECT_MAX_LENGTH),
      refs: (item.references ?? []).flatMap((ref) => (ref.name ? [ref.name] : [])),
      statistics: item.statistics ?? null
    })),
    hasMore: answer.hasMore
  }
}

/**
 * Maps one runtime status answer to the plugin answer. The runtime names the branch as
 * `refs/heads/<name>`; plugins read the short name their other calls return (workspace repos, refs).
 */
export function projectGitStatusAnswer(answer: RuntimeStatusAnswer) {
  return {
    entries: answer.entries.map((entry) => ({
      path: entry.path,
      status: entry.status,
      area: entry.area,
      oldPath: entry.oldPath ?? null,
      added: entry.added ?? null,
      removed: entry.removed ?? null
    })),
    head: answer.head ?? null,
    branch: answer.branch ? answer.branch.replace(/^refs\/heads\//, '') : null,
    upstream: answer.upstreamStatus
      ? {
          hasUpstream: answer.upstreamStatus.hasUpstream,
          upstreamName: answer.upstreamStatus.upstreamName ?? null,
          ahead: answer.upstreamStatus.ahead,
          behind: answer.upstreamStatus.behind
        }
      : null
  }
}
