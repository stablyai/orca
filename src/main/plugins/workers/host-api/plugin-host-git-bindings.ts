import type { z } from 'zod'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'
import { pluginHostRpc } from './plugin-host-runtime-call'
import { callGitOnWorkspace, type PluginGitHostDeps } from './plugin-git-host-router'
import type { PluginHostMethodContext } from './plugin-host-method-bind'

const api = PLUGIN_HOST_API

/** The parts of one runtime answer these bindings read; anything else is dropped. */
const scanAnswer = (value: unknown) => value as { repos: unknown[]; revision: string }
const historyAnswer = (value: unknown) =>
  value as {
    items: {
      id: string
      parentIds: string[]
      subject: string
      author?: string
      timestamp?: number
      references?: { name?: string }[]
    }[]
    hasMore: boolean
  }
const refsAnswer = (value: unknown) =>
  value as {
    id?: string
    name: string
    revision?: string
    category?: string
    worktreePath?: string
  }[]
const statusAnswer = (value: unknown) =>
  value as {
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
const compareAnswer = (value: unknown) =>
  value as {
    entries: { path: string; status: string; oldPath?: string; added?: number; removed?: number }[]
  }
const diffAnswer = (value: unknown) =>
  value as {
    kind: 'text' | 'binary'
    originalContent: string
    modifiedContent: string
  }

/** The paired-server half of the route: absent where no relay runs (headless serve, tests). */
export type PluginGitHostRelay =
  NonNullable<PluginGitHostDeps['callRuntimeEnvironment']> extends never
    ? never
    : {
        resolvePairedWorktreeId(environmentId: string, instanceId: string): string | null
        callRuntimeEnvironment(
          environmentId: string,
          method: string,
          params: unknown,
          signal?: AbortSignal
        ): Promise<unknown>
      }

/** What one `git.*` call runs: this process's runtime RPC, plus the relay when one is bound. */
function gitHostDeps(ctx: PluginHostMethodContext): PluginGitHostDeps {
  const rpc = pluginHostRpc(ctx.services)
  const relay = ctx.services.gitHostRelay ?? null
  return {
    callLocal: (method, params, signal) => rpc(method, params, signal ? { signal } : {}),
    ...(relay
      ? {
          resolvePairedWorktreeId: (environmentId: string, instanceId: string) =>
            relay.resolvePairedWorktreeId(environmentId, instanceId),
          callRuntimeEnvironment: (
            environmentId: string,
            method: string,
            params: unknown,
            signal?: AbortSignal
          ) => relay.callRuntimeEnvironment(environmentId, method, params, signal)
        }
      : {})
  }
}

/**
 * The workspace and repository one call names, with the repository path joined onto the scan's
 * root-relative form. A repository that is not the root itself is addressed by its own path,
 * which is what the runtime git methods take as the worktree selector's `id:` path.
 */
function repoSelector(repo: string): Record<string, unknown> {
  return repo === '' ? {} : { repoPath: repo }
}

export const PLUGIN_GIT_HOST_HANDLERS = {
  'git.workspaceRepos': bind(api['git.workspaceRepos'], async ({ workspaceId }, ctx) => {
    const answer = scanAnswer(
      await callGitOnWorkspace(gitHostDeps(ctx), {
        workspaceId,
        repo: '',
        method: 'worktree.scanGitRepos',
        params: {},
        ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
      })
    )
    return { repos: answer.repos as never, revision: answer.revision }
  }),
  'git.history': bind(api['git.history'], async (params, ctx) => {
    const answer = historyAnswer(
      await callGitOnWorkspace(gitHostDeps(ctx), {
        workspaceId: params.workspaceId,
        repo: params.repo,
        method: 'git.history',
        params: {
          ...repoSelector(params.repo),
          limit: params.limit,
          ...(params.baseRef ? { baseRef: params.baseRef } : {}),
          ...(params.refs ? { refs: params.refs } : {}),
          ...(params.skip === undefined ? {} : { skip: params.skip })
        },
        ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
      })
    )
    return {
      commits: answer.items.map((item) => ({
        sha: item.id,
        parents: item.parentIds,
        author: item.author ?? null,
        timestamp: item.timestamp ?? null,
        subject: item.subject,
        refs: (item.references ?? []).flatMap((ref) => (ref.name ? [ref.name] : []))
      })),
      hasMore: answer.hasMore
    }
  }),
  'git.refs': bind(api['git.refs'], async (params, ctx) => {
    const answer = refsAnswer(
      await callGitOnWorkspace(gitHostDeps(ctx), {
        workspaceId: params.workspaceId,
        repo: params.repo,
        method: 'git.refs',
        params: repoSelector(params.repo),
        ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
      })
    )
    return {
      refs: answer.map((ref) => ({
        id: ref.id ?? ref.name,
        name: ref.name,
        revision: ref.revision ?? null,
        category: ref.category ?? null,
        worktreePath: ref.worktreePath ?? null
      }))
    }
  }),
  'git.status': bind(api['git.status'], async (params, ctx) => {
    const answer = statusAnswer(
      await callGitOnWorkspace(gitHostDeps(ctx), {
        workspaceId: params.workspaceId,
        repo: params.repo,
        method: 'git.status',
        params: repoSelector(params.repo),
        ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
      })
    )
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
      branch: answer.branch ?? null,
      upstream: answer.upstreamStatus
        ? {
            hasUpstream: answer.upstreamStatus.hasUpstream,
            upstreamName: answer.upstreamStatus.upstreamName ?? null,
            ahead: answer.upstreamStatus.ahead,
            behind: answer.upstreamStatus.behind
          }
        : null
    }
  }),
  'git.commitFiles': bind(api['git.commitFiles'], async (params, ctx) => {
    const answer = compareAnswer(
      await callGitOnWorkspace(gitHostDeps(ctx), {
        workspaceId: params.workspaceId,
        repo: params.repo,
        method: 'git.commitCompare',
        params: { ...repoSelector(params.repo), commitId: params.sha },
        ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
      })
    )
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
    const answer =
      params.target === 'WIP'
        ? diffAnswer(
            await callGitOnWorkspace(gitHostDeps(ctx), {
              workspaceId: params.workspaceId,
              repo: params.repo,
              method: 'git.diff',
              params: {
                ...repoSelector(params.repo),
                filePath: requireDiffPath(params.path),
                staged: params.staged === true,
                compareAgainstHead: true
              },
              ...(signal ? { signal } : {})
            })
          )
        : diffAnswer(
            await callGitOnWorkspace(gitHostDeps(ctx), {
              workspaceId: params.workspaceId,
              repo: params.repo,
              method: 'git.commitDiff',
              params: {
                ...repoSelector(params.repo),
                commitOid: params.target,
                filePath: requireDiffPath(params.path)
              },
              ...(signal ? { signal } : {})
            })
          )
    return {
      kind: answer.kind,
      originalContent: answer.originalContent,
      modifiedContent: answer.modifiedContent,
      path: requireDiffPath(params.path)
    }
  })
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
