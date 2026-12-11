import type { z } from 'zod'
import { stripCredentialsFromMessage } from '../../../../shared/git/remotes/git-remote-error'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_GIT_AUTHOR_MAX_LENGTH,
  PLUGIN_GIT_SUBJECT_MAX_LENGTH
} from '../../../../shared/plugins/workers/plugin-host-api-git'
import { bind } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'
import { callGitOnWorkspace, type PluginGitHostDeps } from './plugin-git-host-router'
import type { PairedWorktreeResolution } from '../../../runtime/mobile-desktop-relay/paired-worktree-lookup'
import { pluginGitHostDeps } from './plugin-git-host-deps'
import { PLUGIN_GIT_WRITE_HOST_HANDLERS } from './plugin-host-git-write-bindings'
import { PLUGIN_GIT_GENERATION_HOST_HANDLERS } from './plugin-host-git-generation-bindings'

const api = PLUGIN_HOST_API

/** The parts of each runtime answer these bindings read; anything else is dropped. */
type RuntimeScanAnswer = {
  repos: { relPath: string; name: string; branch: string | null; head: string | null }[]
  revision: string
}
type RuntimeHistoryAnswer = {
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
type RuntimeRefsAnswer = {
  id?: string
  name: string
  revision?: string
  category?: string
  worktreePath?: string
}[]
type RuntimeRemotesAnswer = { name: string; url: string }[]
type RuntimeStatusAnswer = {
  entries: {
    path: string
    status: string
    area: string
    oldPath?: string
    added?: number
    removed?: number
    /** Set by Git for an unresolved merge conflict; absent on hosts before this field. */
    conflictKind?: string
  }[]
  head?: string
  branch?: string
  /** Present when the status read itself failed; the entries are then no clean answer. */
  readError?: string
  upstreamStatus?: {
    hasUpstream: boolean
    upstreamName?: string
    ahead: number
    behind: number
  }
}
type RuntimeCompareAnswer = {
  summary: { commitOid: string; parentOid: string | null; status: string }
  entries: { path: string; status: string; oldPath?: string; added?: number; removed?: number }[]
}
type RuntimeDiffAnswer = {
  kind: 'text' | 'binary'
  originalContent: string
  modifiedContent: string
  /** Present when the diff exceeded the render limit; the contents are then empty by omission. */
  largeDiffRenderLimit?: unknown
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
      removed: entry.removed ?? null,
      // Why not `conflictStatus`: a row Git has not merged has no staging side a write may target.
      conflicted: entry.conflictKind !== undefined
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

/** The paired-server half of the route: absent where no relay runs (headless serve, tests). */
export type PluginGitHostRelay =
  NonNullable<PluginGitHostDeps['callRuntimeEnvironment']> extends never
    ? never
    : {
        resolvePairedWorktreeId(
          environmentId: string,
          instanceId: string
        ): Promise<PairedWorktreeResolution | null>
        callRuntimeEnvironment(
          environmentId: string,
          method: string,
          params: unknown,
          signal?: AbortSignal,
          /** Pairing revision its resolution was read under; absent when it cannot vouch for one. */
          pairingRevision?: number,
          /**
           * The calling plugin's identity, carried so the paired runtime can record who asked.
           * The transport has no wire field for it yet; DP-54847 lands that side of the contract.
           */
          plugin?: { key: string; name: string }
        ): Promise<unknown>
      }

export const PLUGIN_GIT_HOST_HANDLERS = {
  'git.workspaceRepos': bind(api['git.workspaceRepos'], async ({ workspaceId }, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeScanAnswer>(pluginGitHostDeps(ctx), {
      workspaceId,
      repo: '',
      method: 'worktree.scanGitRepos',
      params: {},
      // A folder workspace has no repository of its own, but its contents can hold repositories.
      allowFolderWorkspace: true,
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    return { repos: answer.repos, revision: answer.revision }
  }),
  'git.history': bind(api['git.history'], async (params, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeHistoryAnswer>(pluginGitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.history',
      params: {
        limit: params.limit,
        // The runtime walks HEAD unless `refs` names otherwise, so `baseRef` anchors the page by
        // becoming that selector; an explicit `refs` stays the caller's choice.
        ...(params.baseRef && !params.refs ? { refs: [params.baseRef] } : {}),
        ...(params.refs ? { refs: params.refs } : {}),
        ...(params.skip === undefined ? {} : { skip: params.skip }),
        ...(params.includeStatistics === undefined
          ? {}
          : { includeStatistics: params.includeStatistics })
      },
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    return projectGitHistoryAnswer(answer)
  }),
  'git.refs': bind(api['git.refs'], async (params, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeRefsAnswer>(pluginGitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.refs',
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    return projectGitRefsAnswer(answer)
  }),
  'git.remotes': bind(api['git.remotes'], async (params, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeRemotesAnswer>(pluginGitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.remotes',
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    // The provider stripped already; strip again at the plugin boundary.
    return {
      remotes: answer.map(({ name, url }) => ({ name, url: stripCredentialsFromMessage(url) }))
    }
  }),
  'git.status': bind(api['git.status'], async (params, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeStatusAnswer>(pluginGitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.status',
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    // A failed read answers empty entries with readError; projecting it would look like a clean checkout.
    if (answer.readError !== undefined) {
      throw new PluginHostCallError('action_failed', "this repository's status could not be read")
    }
    return projectGitStatusAnswer(answer)
  }),
  'git.commitFiles': bind(api['git.commitFiles'], async (params, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeCompareAnswer>(pluginGitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.commitCompare',
      params: { commitId: params.sha },
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    // `invalid-commit` and `error` both carry an empty entry list; reporting them as a successful
    // empty listing would hide a failed read behind a valid answer.
    if (answer.summary.status !== 'ready') {
      throw new PluginHostCallError(
        'action_failed',
        answer.summary.status === 'invalid-commit'
          ? 'sha is not a commit of this repository'
          : 'Orca could not read this commit'
      )
    }
    return {
      entries: answer.entries.map((entry) => ({
        path: entry.path,
        status: entry.status,
        oldPath: entry.oldPath ?? null,
        added: entry.added ?? null,
        removed: entry.removed ?? null
      }))
    }
  }),
  'git.diff': bind(api['git.diff'], async (params, ctx) => {
    const signal = ctx.scope.signal
    const path = requireDiffPath(params.path)
    /** A render-limited answer carries empty sides; an error tells the plugin why. */
    const refuseLimitedDiff = (answer: RuntimeDiffAnswer): RuntimeDiffAnswer => {
      if (answer.largeDiffRenderLimit !== undefined) {
        throw new PluginHostCallError('action_failed', 'this diff is too large to read')
      }
      return answer
    }
    const oldPath = params.oldPath ? params.oldPath : undefined
    if (params.target === 'WIP') {
      // A staged rename's original lives at `oldPath`; without it the read falls back to HEAD and
      // reports the whole file as an addition.
      const answer = await callGitOnWorkspace<RuntimeDiffAnswer>(pluginGitHostDeps(ctx), {
        workspaceId: params.workspaceId,
        repo: params.repo,
        method: 'git.diff',
        params: {
          filePath: path,
          staged: params.staged === true,
          compareAgainstHead: true,
          ...(oldPath ? { oldPath } : {})
        },
        ...(signal ? { signal } : {})
      })
      const wip = refuseLimitedDiff(answer)
      return {
        kind: wip.kind,
        originalContent: wip.originalContent,
        modifiedContent: wip.modifiedContent,
        path
      }
    }
    // The runtime treats an absent parent as an empty original, so a commit diff must resolve the
    // parent first — otherwise every modified file reads as a whole-file addition.
    const compare = await callGitOnWorkspace<RuntimeCompareAnswer>(pluginGitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.commitCompare',
      params: { commitId: params.target },
      ...(signal ? { signal } : {})
    })
    if (compare.summary.status !== 'ready') {
      throw new PluginHostCallError('invalid_params', 'target is not a commit of this repository')
    }
    const renamedFrom = compare.entries.find((entry) => entry.path === path)?.oldPath
    const renameSource = renamedFrom ?? oldPath
    const answer = await callGitOnWorkspace<RuntimeDiffAnswer>(pluginGitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.commitDiff',
      params: {
        commitOid: params.target,
        filePath: path,
        parentOid: compare.summary.parentOid,
        ...(renameSource ? { oldPath: renameSource } : {})
      },
      ...(signal ? { signal } : {})
    })
    const committed = refuseLimitedDiff(answer)
    return {
      kind: committed.kind,
      originalContent: committed.originalContent,
      modifiedContent: committed.modifiedContent,
      path
    }
  }),
  // The writes sit in their own module: the same route, plus the refusal wording a person sees.
  ...PLUGIN_GIT_WRITE_HOST_HANDLERS,
  // Generation keeps its own module: one read whose refusal protects the named repository.
  ...PLUGIN_GIT_GENERATION_HOST_HANDLERS
} satisfies Record<string, ReturnType<typeof bind>>

/**
 * The diff methods address one file, so a call without `path` is refused rather than guessing
 * which file the caller meant.
 */
function requireDiffPath(path: string | undefined): string {
  if (!path) {
    throw new PluginHostCallError('invalid_params', 'path is required to read a diff')
  }
  return path
}

export type PluginGitMethodResult<M extends keyof typeof PLUGIN_GIT_HOST_HANDLERS> = z.input<
  (typeof api)[M]['result']
>
