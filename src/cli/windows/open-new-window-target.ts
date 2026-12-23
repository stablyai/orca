import path from 'node:path'
import type { Bot } from '../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { normalizeTypedName } from '../../shared/text/typed-name-normalization'
import type { BotWindowClaim, Stage1WindowClaim } from '../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import type {
  RuntimeRepoList,
  RuntimeWorktreeListResult,
  RuntimeWorktreeRecord
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { getOptionalStringFlag } from '../arguments/flags'
import { resolveHostFlagTarget } from '../hosts/execution-host-flag'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  normalizeWorktreeSelectorForCaller,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'
import {
  matchRepos,
  matchWorktrees,
  maybeResolveLocalPath,
  stripBranchPrefix,
  throwAmbiguousRepos,
  throwAmbiguousWorktrees,
  toProjectClaim,
  toWorkspaceClaim
} from './open-target-matchers'

function labelOfWorktree(wt: RuntimeWorktreeRecord): string {
  return wt.displayName || stripBranchPrefix(wt.branch) || wt.id
}

async function tryResolveWorktreeShow(
  client: RuntimeClient,
  selector: string,
  cwd: string,
  hostFilter: ExecutionHostId | null
): Promise<RuntimeWorktreeRecord | null> {
  const show = (worktree: string) =>
    client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
      worktree,
      matchFolderWorkspaces: true
    })
  try {
    const normalized = await normalizeWorktreeSelectorForCaller(selector, cwd, client)
    const shown = await show(normalized).catch(async (error: unknown) => {
      // Why: `current` from a subdirectory names the enclosing workspace, not one rooted at cwd.
      const isAlias = selector === 'current' || selector === 'active'
      if (!isAlias || client.isRemote || !isSelectorNotFound(error)) {
        throw error
      }
      return show(await resolveCurrentWorktreeSelector(cwd, client, 'current'))
    })
    const wt = shown.result.worktree
    if (wt.isArchived) {
      return null
    }
    const hostId = normalizeExecutionHostId(wt.hostId) ?? LOCAL_EXECUTION_HOST_ID
    return hostFilter && hostId !== hostFilter ? null : wt
  } catch (error) {
    if (isSelectorNotFound(error)) {
      return null
    }
    throw error
  }
}

function isSelectorNotFound(error: unknown): boolean {
  return error instanceof RuntimeClientError && error.code === 'selector_not_found'
}

function matchBots(bots: readonly Bot[], selector: string): Bot[] {
  const trimmed = selector.trim()
  if (trimmed.startsWith('id:')) {
    const id = trimmed.slice('id:'.length)
    return bots.filter((bot) => bot.id === id)
  }
  const stripped = trimmed.startsWith('name:') ? trimmed.slice('name:'.length) : trimmed
  if (!trimmed.startsWith('name:')) {
    const byId = bots.filter((bot) => bot.id === stripped)
    if (byId.length > 0) {
      return byId
    }
  }
  const normalized = normalizeTypedName(stripped)
  return bots.filter((bot) => normalizeTypedName(bot.name) === normalized)
}

export async function resolveOpenNewWindowClaim(params: {
  readonly flags: Map<string, string | boolean>
  readonly client: RuntimeClient
  readonly cwd: string
}): Promise<{ readonly claim: Stage1WindowClaim | BotWindowClaim; readonly label: string }> {
  const { flags, client, cwd } = params
  const explicitProject = getOptionalStringFlag(flags, 'project')
  const explicitWorktree = getOptionalStringFlag(flags, 'worktree')
  const explicitBot = getOptionalStringFlag(flags, 'bot')
  const positionalTarget = getOptionalStringFlag(flags, 'target')
  const hostTarget = await resolveHostFlagTarget(flags, client)
  const hostFilter: ExecutionHostId | null = hostTarget?.id ?? null

  const explicitTargetCount = [explicitProject, explicitWorktree, explicitBot].filter(
    Boolean
  ).length
  if (explicitTargetCount > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass only one of --project, --worktree, or --bot.'
    )
  }
  if (positionalTarget && explicitTargetCount > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass a positional <project|workspace> or one of --project/--worktree/--bot, not both.'
    )
  }

  if (explicitBot) {
    if (hostTarget?.kind === 'ssh') {
      throw new RuntimeClientError(
        'invalid_argument',
        'Bots run on this machine or a paired Orca server, not SSH targets.'
      )
    }
    if (client.isRemote && !hostTarget) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --host <host> when using --new-window --bot with a remote environment; desktop windows open on this machine.'
      )
    }
    const claimHostId: ExecutionHostId =
      hostTarget?.kind === 'runtime' ? hostTarget.id : LOCAL_EXECUTION_HOST_ID
    const botsClient =
      hostTarget?.kind === 'runtime'
        ? new RuntimeClient(client.userDataPath, undefined, null, hostTarget.environmentId)
        : client
    const { bots, botsEnabled } = (
      await botsClient.call<{ bots: Bot[]; botsEnabled?: boolean }>('bots.list')
    ).result
    if (botsEnabled === false) {
      throw new RuntimeClientError('invalid_argument', 'Bots are turned off in Settings.')
    }
    const matched = matchBots(bots, explicitBot)
    if (matched.length === 0) {
      throw new RuntimeClientError('selector_not_found', `Bot not found: ${explicitBot}`)
    }
    if (matched.length > 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Ambiguous bot "${explicitBot}": matched ${matched.length} bots. Pass the bot id.`,
        { matches: matched.map((bot) => ({ id: bot.id, name: bot.name })) }
      )
    }
    const bot = matched[0]
    return {
      claim: {
        kind: 'bot',
        hostId: claimHostId,
        homeWorkspaceKey: folderWorkspaceKey(bot.folderWorkspaceId),
        botId: bot.id
      },
      label: bot.name
    }
  }

  if (explicitProject) {
    const { repos } = (await client.call<RuntimeRepoList>('repo.list')).result
    const matched = matchRepos(repos, explicitProject, cwd, hostFilter)
    if (matched.length === 0) {
      throw new RuntimeClientError('selector_not_found', `Project not found: ${explicitProject}`)
    }
    if (matched.length > 1) {
      throwAmbiguousRepos(explicitProject, matched)
    }
    return { claim: toProjectClaim(matched[0]), label: matched[0].displayName }
  }

  if (explicitWorktree) {
    const shown = await tryResolveWorktreeShow(client, explicitWorktree, cwd, hostFilter)
    if (shown) {
      return { claim: toWorkspaceClaim(shown), label: labelOfWorktree(shown) }
    }
    const { worktrees } = (await client.call<RuntimeWorktreeListResult>('worktree.list')).result
    const matched = matchWorktrees(worktrees, explicitWorktree, cwd, hostFilter)
    if (matched.length === 0) {
      throw new RuntimeClientError('selector_not_found', `Workspace not found: ${explicitWorktree}`)
    }
    if (matched.length > 1) {
      throwAmbiguousWorktrees(explicitWorktree, matched)
    }
    return { claim: toWorkspaceClaim(matched[0]), label: labelOfWorktree(matched[0]) }
  }

  if (!positionalTarget) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass a project, workspace, or --bot to open in a new window. Usage: orca open --new-window [<project|workspace> | --bot <bot>]'
    )
  }

  const isExplicitWorkspaceSelector =
    positionalTarget === 'current' ||
    positionalTarget === 'active' ||
    positionalTarget.startsWith('branch:') ||
    parseWorkspaceKey(positionalTarget)?.type === 'folder'

  if (isExplicitWorkspaceSelector) {
    const shown = await tryResolveWorktreeShow(client, positionalTarget, cwd, hostFilter)
    if (shown) {
      return { claim: toWorkspaceClaim(shown), label: labelOfWorktree(shown) }
    }
    const { worktrees } = (await client.call<RuntimeWorktreeListResult>('worktree.list')).result
    const matched = matchWorktrees(worktrees, positionalTarget, cwd, hostFilter)
    if (matched.length === 1) {
      return { claim: toWorkspaceClaim(matched[0]), label: labelOfWorktree(matched[0]) }
    }
    if (matched.length > 1) {
      throwAmbiguousWorktrees(positionalTarget, matched)
    }
    throw new RuntimeClientError('selector_not_found', `Workspace not found: ${positionalTarget}`)
  }

  const [{ result: repoList }, { result: worktreeList }] = await Promise.all([
    client.call<RuntimeRepoList>('repo.list'),
    client.call<RuntimeWorktreeListResult>('worktree.list')
  ])
  const matchedRepos = matchRepos(repoList.repos, positionalTarget, cwd, hostFilter)
  const matchedWorktrees = matchWorktrees(worktreeList.worktrees, positionalTarget, cwd, hostFilter)
  const nonMainWorktrees = matchedWorktrees.filter((wt) => !wt.isMainWorktree)

  if (nonMainWorktrees.length === 1 && matchedRepos.length === 0) {
    return {
      claim: toWorkspaceClaim(nonMainWorktrees[0]),
      label: labelOfWorktree(nonMainWorktrees[0])
    }
  }
  if (matchedRepos.length === 1 && nonMainWorktrees.length === 0) {
    return { claim: toProjectClaim(matchedRepos[0]), label: matchedRepos[0].displayName }
  }
  if (matchedRepos.length > 1) {
    throwAmbiguousRepos(positionalTarget, matchedRepos)
  }
  if (matchedWorktrees.length === 1 && matchedRepos.length === 0) {
    return {
      claim: toWorkspaceClaim(matchedWorktrees[0]),
      label: labelOfWorktree(matchedWorktrees[0])
    }
  }
  if (matchedWorktrees.length > 1) {
    throwAmbiguousWorktrees(positionalTarget, matchedWorktrees)
  }
  if (matchedRepos.length === 1 && nonMainWorktrees.length > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous target "${positionalTarget}": matches both a project and a workspace. Pass --project or --worktree.`
    )
  }

  const folderFallback = await tryResolveWorktreeShow(
    client,
    maybeResolveLocalPath(positionalTarget, cwd)
      ? `path:${path.resolve(cwd, positionalTarget)}`
      : `name:${positionalTarget}`,
    cwd,
    hostFilter
  )
  if (folderFallback) {
    return {
      claim: toWorkspaceClaim(folderFallback),
      label: folderFallback.displayName || folderFallback.id
    }
  }

  throw new RuntimeClientError(
    'selector_not_found',
    `No project or workspace matched "${positionalTarget}".`
  )
}
