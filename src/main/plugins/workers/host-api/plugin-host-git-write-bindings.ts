import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'
import { pluginGitHostDeps } from './plugin-git-host-deps'
import { callGitOnWorkspace } from './plugin-git-host-router'
import {
  pluginRuntimeErrorIs,
  pluginRuntimeFailure,
  type PluginRuntimeRpc
} from './plugin-host-runtime-call'
import { BranchSwitchRefusedError } from '../../../git/worktrees/checkout/branch-switch'
import { BranchSwitchCollisionError } from '../../../git/worktrees/checkout/branch-switch-target'
import type { PluginHostMethodContext } from './plugin-host-method-bind'

const api = PLUGIN_HOST_API

/** A landed create names the branch it made; any other outcome carries the reason it did not. */
type RuntimeCreateBranchAnswer = {
  outcome: 'landed' | 'conflicted' | 'refused' | 'landed-with-warning' | 'empty'
  branch: string
  message?: string
}
/** A switch answers the branch the checkout now has; `warning` is for Orca's own notice. */
type RuntimeSwitchBranchAnswer = { branch: string }
/** Commit answers whether Git landed it; `error` is Git's own reason, as Source Control shows it. */
type RuntimeCommitAnswer = { success: boolean; error?: string; sha?: string }
/** The one history row the binding reads back as the new HEAD. */
type RuntimeHistoryPage = { items: { id: string }[] }

/** The caller as the runtime and a paired server record it: the key always, the display name when known. */
function pluginIdentity(ctx: PluginHostMethodContext): { key: string; name: string } {
  return { key: ctx.pluginId, name: ctx.scope.pluginName ?? ctx.pluginId }
}

/**
 * The runtime call behind a Git write. `pluginHostRpc` replaces every refusal with a fixed
 * message; a person asked for these actions and must see why a switch or a new branch was
 * refused, so those two refusals keep the runtime's own wording — the runtime wraps the thrown
 * error as `cause` — and every other failure keeps the fixed one (plan DP-20261201-11 §6.3.3).
 */
function callGitWrite(ctx: PluginHostMethodContext): PluginRuntimeRpc {
  const call = ctx.services.runtimeRpc
  if (!call) {
    throw new PluginHostCallError('unavailable', 'this Orca host cannot run workspace actions')
  }
  return async (method, params, options = {}) => {
    ctx.scope.assertActive()
    try {
      return await call(method, params, {
        ...(options.signal ? { signal: options.signal } : {}),
        beforeEffect: () => ctx.scope.assertActive(),
        plugin: pluginIdentity(ctx)
      })
    } catch (error) {
      if (
        pluginRuntimeErrorIs(error, BranchSwitchRefusedError) ||
        pluginRuntimeErrorIs(error, BranchSwitchCollisionError)
      ) {
        throw new PluginHostCallError(
          'action_failed',
          error instanceof Error ? error.message : String(error)
        )
      }
      throw pluginRuntimeFailure(error)
    }
  }
}

/**
 * The runtime call behind a file write: the same route as the reads, the repository named by
 * `repo`, and paths relative to that repository's root (plan DP-20261208-01 REQ-008).
 */
async function runGitFileWrite(
  ctx: PluginHostMethodContext,
  params: { workspaceId: string; repo: string; paths: string[] },
  method: 'git.bulkStage' | 'git.bulkUnstage' | 'git.bulkDiscard'
): Promise<void> {
  ctx.scope.assertActive()
  await callGitOnWorkspace(pluginGitHostDeps(ctx, callGitWrite(ctx)), {
    workspaceId: params.workspaceId,
    repo: params.repo,
    method,
    params: { filePaths: params.paths },
    plugin: pluginIdentity(ctx),
    // Every file write must land in the repository it names, never the root one by accident.
    requireRepoPathSupport: true,
    ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
  })
}

/**
 * The Git writes a worker may run: the same single route as the reads, run only while the
 * plugin's approval still holds, and keeping the runtime's own reason for a refused branch
 * switch or a taken branch name (plan DP-20261201-11 REQ-014, REQ-015).
 */
export const PLUGIN_GIT_WRITE_HOST_HANDLERS = {
  'git.fetch': bind(api['git.fetch'], async ({ workspaceId }, ctx) => {
    ctx.scope.assertActive()
    await callGitOnWorkspace(pluginGitHostDeps(ctx, callGitWrite(ctx)), {
      workspaceId,
      repo: '',
      method: 'git.fetch',
      plugin: pluginIdentity(ctx),
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    return { ok: true as const }
  }),
  'git.pull': bind(api['git.pull'], async ({ workspaceId }, ctx) => {
    ctx.scope.assertActive()
    await callGitOnWorkspace(pluginGitHostDeps(ctx, callGitWrite(ctx)), {
      workspaceId,
      repo: '',
      method: 'git.pull',
      plugin: pluginIdentity(ctx),
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    return { ok: true as const }
  }),
  'git.createBranch': bind(api['git.createBranch'], async (params, ctx) => {
    ctx.scope.assertActive()
    const answer = await callGitOnWorkspace<RuntimeCreateBranchAnswer>(
      pluginGitHostDeps(ctx, callGitWrite(ctx)),
      {
        workspaceId: params.workspaceId,
        repo: '',
        method: 'git.createBranch',
        params: { name: params.name, startPoint: params.startPoint },
        plugin: pluginIdentity(ctx),
        ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
      }
    )
    if (answer.outcome !== 'landed') {
      throw new PluginHostCallError(
        'action_failed',
        answer.message ?? 'Orca could not create the branch'
      )
    }
    return { ok: true as const, branch: answer.branch }
  }),
  'git.switchBranch': bind(api['git.switchBranch'], async (params, ctx) => {
    ctx.scope.assertActive()
    const answer = await callGitOnWorkspace<RuntimeSwitchBranchAnswer>(
      pluginGitHostDeps(ctx, callGitWrite(ctx)),
      {
        workspaceId: params.workspaceId,
        repo: '',
        method: 'git.switchBranch',
        params: { target: { kind: 'local', name: params.name } },
        plugin: pluginIdentity(ctx),
        ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
      }
    )
    return { ok: true as const, branch: answer.branch }
  }),
  'git.stage': bind(api['git.stage'], async (params, ctx) => {
    await runGitFileWrite(ctx, params, 'git.bulkStage')
    return { ok: true as const }
  }),
  'git.unstage': bind(api['git.unstage'], async (params, ctx) => {
    await runGitFileWrite(ctx, params, 'git.bulkUnstage')
    return { ok: true as const }
  }),
  'git.discard': bind(api['git.discard'], async (params, ctx) => {
    await runGitFileWrite(ctx, params, 'git.bulkDiscard')
    return { ok: true as const }
  }),
  'git.commit': bind(api['git.commit'], async (params, ctx) => {
    ctx.scope.assertActive()
    const deps = pluginGitHostDeps(ctx, callGitWrite(ctx))
    const answer = await callGitOnWorkspace<RuntimeCommitAnswer>(deps, {
      workspaceId: params.workspaceId,
      repo: params.repo,
      method: 'git.commit',
      params: { message: params.message },
      plugin: pluginIdentity(ctx),
      // The commit must land in the repository it names, never the root one by accident.
      requireRepoPathSupport: true,
      ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
    })
    if (!answer.success) {
      throw new PluginHostCallError(
        'action_failed',
        answer.error ?? 'Orca could not commit the staged changes'
      )
    }
    // The runtime answers the commit it created. An older server does not, and only then does the
    // lightest read that names HEAD supply an id — and a failed read must not undo a commit that
    // already landed, so its answer is null rather than an error.
    const sha =
      answer.sha ??
      (await callGitOnWorkspace<RuntimeHistoryPage>(deps, {
        workspaceId: params.workspaceId,
        repo: params.repo,
        method: 'git.history',
        params: { limit: 1, refs: 'head' },
        ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
      })
        .then((head) => head.items[0]?.id ?? null)
        .catch(() => null))
    return { ok: true as const, sha }
  })
} satisfies Record<string, ReturnType<typeof bind>>
