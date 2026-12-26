import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WindowProjectFolds } from '#shared/window-ownership/project-folds'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { ProjectFoldRequest } from '../../../window-ownership/project-folds'
import { getRuntimeDesktopSurface } from '../../../construction/runtime-desktop-surface'
import { hostQualifiedRepoSelector } from '../../../workspaces/catalog/runtime-repo-selector'
import { InvalidArgumentError, type RpcContext } from '../../core'

export async function projectFoldsForWindow(
  ctx: RpcContext,
  requestedKey?: string,
  change?: { repo: string; repoHostId?: ExecutionHostId; collapsed: boolean }
): Promise<WindowProjectFolds> {
  if (
    ctx.caller?.kind !== 'local-cli' ||
    ctx.pairedDeviceId !== undefined ||
    ctx.plugin ||
    (ctx.callerScope && ctx.callerScope.kind !== 'owner')
  ) {
    throw new InvalidArgumentError('Only the local Orca CLI can address a project sidebar.')
  }
  const desktop = getRuntimeDesktopSurface()
  if (!desktop.windowIdOfKey) {
    throw new RemoteRuntimeClientError(
      'incompatible_runtime',
      'Project folds require the local desktop with its built-in runtime. A standalone backend cannot access window sidebars.'
    )
  }
  const repos = change
    ? [await ctx.runtime.showRepo(hostQualifiedRepoSelector(change.repo, change.repoHostId))]
    : ctx.runtime.listVisibleRepos()
  if (
    change &&
    (typeof repos[0].hiddenAt === 'number' ||
      (change.repoHostId && getRepoExecutionHostId(repos[0]) !== change.repoHostId))
  ) {
    throw new InvalidArgumentError('The selected registration is not available in the sidebar.')
  }
  const live = ctx.runtime.windowOwnership.listWindows().windows.filter((entry) => entry.live)
  const target = requestedKey
    ? live.find((entry) => entry.windowKey === requestedKey)
    : live.length === 1
      ? live[0]
      : undefined
  const windowId = target && desktop.windowIdOfKey(target.windowKey)
  if (!target || target.kind === 'tab' || windowId == null || !desktop.hasLiveRenderer(windowId)) {
    throw new InvalidArgumentError(
      'Specify one live project sidebar with --window <key> from `orca window list`.'
    )
  }
  const windowKey = target.windowKey
  const targets = repos.map((repo) => ({ repoId: repo.id, hostId: getRepoExecutionHostId(repo) }))
  const request = new ProjectFoldRequest(ctx.runtime, target, targets, change?.collapsed)
  await desktop.requestRenderer(windowId, {
    channel: 'ui:requestProjectFolds',
    replyChannel: 'ui:projectFoldsReply',
    payload: request.payload,
    timeoutMs: 3000,
    timeoutMessage:
      'The sidebar did not respond. Check the fold with repo show --json before retrying.',
    signal: ctx.signal
  })
  const { states } = request
  if (states.length !== targets.length || (change && states[0] !== change.collapsed)) {
    throw new InvalidArgumentError(
      'Cannot confirm this project in that window. Check the host, window and Group by Project view.'
    )
  }
  const folds = targets.flatMap((repo, index) => {
    const collapsed = states[index]
    return typeof collapsed === 'boolean' ? [{ ...repo, collapsed }] : []
  })
  return { windowKey, folds }
}
