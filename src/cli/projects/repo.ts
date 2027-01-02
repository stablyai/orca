import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { formatRepoList, formatRepoRefs, formatRepoShow } from './repo-format'
import { withoutEmbeddedIconData } from './project-list-icon'
import { printResult } from '../output/command-result-output'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalRepoKind,
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getRequiredStringFlag
} from '../arguments/flags'
import { resolveRepoPathArgument } from './repo-path-arguments'
import { withWslProjectHostNextStep } from './wsl-project-host-next-step'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { attachCliErrorData } from '../workspaces/worktree-setup-decision-recovery'
import { resolveHostFlagTarget } from '../hosts/execution-host-flag'
import { followUpServerFlag } from '../hosts/remote-server-selection'

/** `inherit` clears the pick; anything else must name a profile on the repo's Orca host. */
async function resolveBrowserProfileFlag(
  client: HandlerContext['client'],
  value: string,
  serverFlag?: string
): Promise<string | null> {
  if (value === 'inherit') {
    return null
  }
  const { profiles } = (await client.call('browser.profileList')).result
  if (!profiles.some((profile) => profile.id === value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Browser profile ${value} was not found. Run \`orca browser tab profile list${serverFlag ? ` ${serverFlag}` : ''}\` to see profile ids.`
    )
  }
  return value
}

/** `inherit` clears the repo's decision so the global Agent folder trust setting applies. */
function getAgentWorkspaceTrustFlag(
  flags: HandlerContext['flags']
): 'pre-trust' | 'agent-asks' | null | undefined {
  const value = getOptionalStringFlag(flags, 'agent-workspace-trust')
  if (value === undefined || value === 'pre-trust' || value === 'agent-asks') {
    return value
  }
  if (value === 'inherit') {
    return null
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--agent-workspace-trust must be pre-trust, agent-asks, or inherit.'
  )
}

async function setRepoHidden(
  { flags, client, json }: Pick<HandlerContext, 'flags' | 'client' | 'json'>,
  hidden: boolean
): Promise<void> {
  const host = await resolveHostFlagTarget(flags, client)
  const result = await client.call('repo.setHidden', {
    repo: getRequiredStringFlag(flags, 'repo'),
    hidden,
    ...(host ? { repoHostId: host.id } : {})
  })
  printResult(result, json, formatRepoShow)
}

/** Git reports a mistyped path as "no repository"; the host that looked there knows better. */
async function describeUnusableFolder(
  client: HandlerContext['client'],
  path: string
): Promise<string | null> {
  const status = await client.call('folderWorkspace.getPathStatus', { scope: 'path', path }).then(
    (response) => response.result.status,
    () => null
  )
  if (status?.reason === 'missing') {
    return `Folder does not exist: ${path}. Choose an existing folder.`
  }
  return status?.reason === 'not-directory'
    ? `Path is not a folder: ${path}. Choose a folder instead.`
    : null
}

export const REPO_HANDLERS: Record<string, CommandHandler> = {
  'repo list': async ({ client, json }) => {
    const response =
      await client.call<Extract<RpcResultByMethod['repo.list'], { repos: unknown }>>('repo.list')
    const result = json
      ? { ...response.result, repos: response.result.repos.map(withoutEmbeddedIconData) }
      : response.result
    printResult({ ...response, result }, json, formatRepoList)
  },
  'repo add': async ({ flags, client, cwd, json }) => {
    const repoPath = getRequiredStringFlag(flags, 'path')
    const kind = getOptionalRepoKind(flags)
    const path = resolveRepoPathArgument(repoPath, cwd, client.isRemote, 'Remote repo add')
    const result = await client
      .call('repo.add', { path, ...(kind === undefined ? {} : { kind }) })
      .catch(async (error: unknown) => {
        if (
          error instanceof RuntimeClientError &&
          kind !== 'folder' &&
          error.message.startsWith('Not a valid git repository:')
        ) {
          const problem = await describeUnusableFolder(client, path)
          if (problem && error instanceof RuntimeRpcFailureError) {
            const { response } = error
            throw new RuntimeRpcFailureError({
              ...response,
              error: { ...response.error, message: problem }
            })
          }
          throw attachCliErrorData(error, {
            ...(error.data && typeof error.data === 'object' ? error.data : {}),
            nextSteps: [
              'This directory is not itself a Git repository (for example, a parent folder of separate Git repositories). To open it as a folder workspace without Git worktrees or source control, rerun this command with --kind folder.'
            ]
          })
        }
        throw await withWslProjectHostNextStep(error, client)
      })
    printResult(result, json, formatRepoShow)
  },
  'repo show': async ({ flags, client, json }) => {
    const result = await client.call('repo.show', {
      repo: getRequiredStringFlag(flags, 'repo')
    })
    printResult(result, json, formatRepoShow)
  },
  'repo set': async ({ flags, client, json }) => {
    const repo = getRequiredStringFlag(flags, 'repo')
    const visibility = getOptionalStringFlag(flags, 'external-worktree-visibility')
    const browserProfile = getOptionalStringFlag(flags, 'browser-profile')
    const agentWorkspaceTrust = getAgentWorkspaceTrustFlag(flags)
    const upstream = getOptionalStringFlagAllowingEmpty(flags, 'upstream')
    if (
      visibility === undefined &&
      browserProfile === undefined &&
      agentWorkspaceTrust === undefined &&
      upstream === undefined
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --upstream, --external-worktree-visibility, --browser-profile or --agent-workspace-trust.'
      )
    }
    if (
      visibility !== undefined &&
      visibility !== 'show' &&
      visibility !== 'hide' &&
      visibility !== 'inherit'
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--external-worktree-visibility must be show, hide, or inherit.'
      )
    }
    if (upstream !== undefined && upstream.trim() !== 'none') {
      throw new RuntimeClientError('invalid_argument', '--upstream must be none.')
    }
    const browserProfileId =
      browserProfile === undefined
        ? undefined
        : await resolveBrowserProfileFlag(client, browserProfile, followUpServerFlag(flags))
    const result = await client.call('repo.update', {
      repo,
      updates: {
        ...(upstream === undefined ? {} : { upstream: null }),
        ...(visibility === undefined
          ? {}
          : { externalWorktreeVisibility: visibility === 'inherit' ? null : visibility }),
        ...(browserProfileId === undefined ? {} : { browserProfileId }),
        ...(agentWorkspaceTrust === undefined ? {} : { agentWorkspaceTrust })
      }
    })
    // A host from before per-repo trust decisions drops the field and still answers with its row.
    if (agentWorkspaceTrust && result.result.repo.agentWorkspaceTrust !== agentWorkspaceTrust) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support per-repo agent folder trust. Update Orca on that host.'
      )
    }
    // A host from before per-repo browser profiles drops the field and still answers with its row.
    if (
      browserProfileId !== undefined &&
      (result.result.repo.browserProfileId ?? null) !== browserProfileId
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        visibility === undefined
          ? 'This Orca host does not support per-repo browser profiles. Update Orca on that host.'
          : 'This Orca host does not support per-repo browser profiles, so only the worktree visibility was saved. Update Orca on that host.'
      )
    }
    printResult(result, json, formatRepoShow)
  },
  'repo hide': (context) => setRepoHidden(context, true),
  'repo unhide': (context) => setRepoHidden(context, false),
  'repo remove': async ({ flags, client, json }) => {
    const result = await client.call(
      'repo.rm',
      { repo: getRequiredStringFlag(flags, 'repo') },
      { timeoutMs: 15_000 }
    )
    printResult(result, json, () => 'Removed project.')
  },
  'repo set-base-ref': async ({ flags, client, json }) => {
    const result = await client.call('repo.setBaseRef', {
      repo: getRequiredStringFlag(flags, 'repo'),
      ref: getRequiredStringFlag(flags, 'ref')
    })
    printResult(result, json, formatRepoShow)
  },
  'repo search-refs': async ({ flags, client, json }) => {
    const result = await client.call('repo.searchRefs', {
      repo: getRequiredStringFlag(flags, 'repo'),
      query: getRequiredStringFlag(flags, 'query'),
      limit: getOptionalPositiveIntegerFlag(flags, 'limit')
    })
    printResult(result, json, formatRepoRefs)
  }
}
