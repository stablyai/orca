import type { z } from 'zod'
import { posix } from 'node:path'
import { stripCredentialsFromMessage } from '../../../../shared/git/remotes/git-remote-error'
import type { GitBranchChangeStatus } from '../../../../shared/git/status/git-status-types'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import {
  projectGitHistoryAnswer,
  projectGitRefsAnswer,
  projectGitStatusAnswer,
  type RuntimeHistoryAnswer,
  type RuntimeRefsAnswer,
  type RuntimeStatusAnswer
} from './plugin-host-git-projections'
import { bind } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'
import { pluginHostRenderer, pluginHostRpc } from './plugin-host-runtime-call'
import { callGitOnWorkspace, type PluginGitHostDeps } from './plugin-git-host-router'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import type { PairedWorktreeResolution } from '../../../runtime/mobile-desktop-relay/paired-worktree-lookup'

const api = PLUGIN_HOST_API

/** The parts of each runtime answer these bindings read; anything else is dropped. */
type RuntimeScanAnswer = {
  repos: { relPath: string; name: string; branch: string | null; head: string | null }[]
  revision: string
}
type RuntimeRemotesAnswer = { name: string; url: string }[]
type RuntimeCompareAnswer = {
  /** The commit pair the entries were read against; `git.commitFiles` ignores it. */
  summary: {
    commitOid: string
    parentOid: string | null
    compareRef: string
    baseRef: string
    status: string
  }
  entries: {
    path: string
    status: GitBranchChangeStatus
    oldPath?: string
    added?: number
    removed?: number
  }[]
}
type RuntimeDiffAnswer = {
  kind: 'text' | 'binary'
  originalContent: string
  modifiedContent: string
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
            signal?: AbortSignal,
            pairingRevision?: number
          ) => relay.callRuntimeEnvironment(environmentId, method, params, signal, pairingRevision)
        }
      : {})
  }
}

export const PLUGIN_GIT_HOST_HANDLERS = {
  'git.workspaceRepos': bind(api['git.workspaceRepos'], async ({ workspaceId }, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeScanAnswer>(gitHostDeps(ctx), {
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
    const answer = await callGitOnWorkspace<RuntimeHistoryAnswer>(gitHostDeps(ctx), {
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
    const answer = await callGitOnWorkspace<RuntimeRefsAnswer>(gitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.refs',
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    return projectGitRefsAnswer(answer)
  }),
  'git.remotes': bind(api['git.remotes'], async (params, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeRemotesAnswer>(gitHostDeps(ctx), {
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
    const answer = await callGitOnWorkspace<RuntimeStatusAnswer>(gitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.status',
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    return projectGitStatusAnswer(answer)
  }),
  'git.commitFiles': bind(api['git.commitFiles'], async (params, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeCompareAnswer>(gitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.commitCompare',
      params: { commitId: params.sha },
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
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
  'editor.openDiff': bind(api['editor.openDiff'], async (params, ctx) => {
    ctx.scope.assertActive()
    // Why normalise first: Git lists entries by canonical path, and the renderer opens the tab by
    // the same path, so `src//a.ts` and `src/./a.ts` must reach it as `src/a.ts`.
    const path = posix.normalize(params.path)
    if (params.target === 'WIP') {
      // Why no Git read: the plugin already knows the row's staged side from `git.status`.
      await pluginHostRenderer(ctx.services).openDiff({
        kind: 'open-diff',
        workspaceId: params.workspaceId,
        repo: params.repo,
        path,
        source: {
          kind: 'worktree',
          staged: params.staged === true,
          // A staged rename's original lives under the old path; the renderer reads it there.
          ...(params.oldPath ? { oldPath: params.oldPath } : {})
        }
      })
      return { opened: true as const }
    }
    const answer = await callGitOnWorkspace<RuntimeCompareAnswer>(gitHostDeps(ctx), {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.commitCompare',
      params: { commitId: params.target },
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    // A root commit has no parent to compare against; its diff is the empty tree, not this commit.
    if (answer.summary.status !== 'ready' || answer.summary.parentOid === null) {
      throw new PluginHostCallError('action_failed', `commit ${params.target} cannot be compared`)
    }
    const entry = answer.entries.find((item) => item.path === path)
    if (!entry) {
      throw new PluginHostCallError(
        'action_failed',
        `${path} is not part of commit ${params.target}`
      )
    }
    // The plugin may have lost approval while the commit was read.
    ctx.scope.assertActive()
    await pluginHostRenderer(ctx.services).openDiff({
      kind: 'open-diff',
      workspaceId: params.workspaceId,
      repo: params.repo,
      path,
      source: {
        kind: 'commit',
        compare: {
          commitOid: answer.summary.commitOid,
          parentOid: answer.summary.parentOid,
          compareRef: answer.summary.compareRef,
          baseRef: answer.summary.baseRef
        },
        entry
      }
    })
    return { opened: true as const }
  }),
  'git.diff': bind(api['git.diff'], async (params, ctx) => {
    const signal = ctx.scope.signal
    const path = requireDiffPath(params.path)
    const oldPath = params.oldPath ? params.oldPath : undefined
    if (params.target === 'WIP') {
      // A staged rename's original lives at `oldPath`; without it the read falls back to HEAD and
      // reports the whole file as an addition.
      const answer = await callGitOnWorkspace<RuntimeDiffAnswer>(gitHostDeps(ctx), {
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
      return {
        kind: answer.kind,
        originalContent: answer.originalContent,
        modifiedContent: answer.modifiedContent,
        path
      }
    }
    // The runtime treats an absent parent as an empty original, so a commit diff must resolve the
    // parent first — otherwise every modified file reads as a whole-file addition.
    const compare = await callGitOnWorkspace<RuntimeCompareAnswer>(gitHostDeps(ctx), {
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
    const answer = await callGitOnWorkspace<RuntimeDiffAnswer>(gitHostDeps(ctx), {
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
    return {
      kind: answer.kind,
      originalContent: answer.originalContent,
      modifiedContent: answer.modifiedContent,
      path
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
