import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import type { ProjectFold, WindowProjectFolds } from '#shared/window-ownership/project-folds'
import { getRequiredStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { rejectNonlocalSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { resolveHostFlagTarget } from '../hosts/execution-host-flag'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

function sidebarWindow({ flags, client }: HandlerContext): { windowKey?: string } {
  rejectNonlocalSelectionFlags(flags, 'the sidebar of a local Orca window.')
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --environment local to address a desktop sidebar.'
    )
  }
  if (!flags.has('window')) {
    return {}
  }
  const windowKey = getRequiredStringFlag(flags, 'window').trim()
  if (!windowKey) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass an exact window key from `orca window list`.'
    )
  }
  return { windowKey }
}

function unsupported(error: unknown): never {
  if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update the local Orca desktop app to control sidebar project folds.'
    )
  }
  throw error
}

export async function setRepoCollapsed(ctx: HandlerContext, collapsed: boolean): Promise<void> {
  const target = sidebarWindow(ctx)
  const repo = getRequiredStringFlag(ctx.flags, 'repo')
  const host = await resolveHostFlagTarget(ctx.flags, ctx.client)
  if (host?.kind === 'runtime') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Choose a local or SSH registration on this desktop.'
    )
  }
  const result = await ctx.client
    .call<ProjectFold & { windowKey: string }>('window.setProjectCollapsed', {
      ...target,
      repo,
      collapsed,
      ...(host ? { repoHostId: host.id } : {})
    })
    .catch(unsupported)
  const saved = result.result
  if (
    saved.collapsed !== collapsed ||
    !saved.repoId ||
    !saved.windowKey ||
    (host && host.id !== saved.hostId) ||
    (target.windowKey && target.windowKey !== saved.windowKey)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Could not verify the project fold. Check repo show --json.'
    )
  }
  printResult(
    result,
    ctx.json,
    ({ repoId, windowKey }) =>
      `${collapsed ? 'Collapsed' : 'Expanded'} ${repoId} in window ${windowKey}`
  )
}

export async function repoFoldReader(
  ctx: HandlerContext
): Promise<(repo: Repo) => Repo & { collapsed?: boolean }> {
  const explicit = ctx.flags.has('window')
  if (explicit && !ctx.json) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --json with --window to read project folds.'
    )
  }
  if (!explicit && (!ctx.json || ctx.client.isRemote)) {
    return (repo) => repo
  }
  const target = sidebarWindow(ctx)
  const snapshot = await ctx.client
    .call<WindowProjectFolds>('window.projectFolds', target)
    .catch((error: unknown) => {
      // A catalog read still works with no desktop, several windows or an older host.
      if (explicit || !(error instanceof RuntimeClientError)) {
        unsupported(error)
      }
      return null
    })
  const folds = new Map(
    snapshot?.result.folds.map(({ repoId, hostId, collapsed }) => [
      getRepoHostIdentityForParts(repoId, hostId),
      collapsed
    ])
  )
  return (repo) => {
    const value = folds.get(getRepoHostIdentity(repo))
    return value === undefined || typeof repo.hiddenAt === 'number'
      ? repo
      : { ...repo, collapsed: value }
  }
}
