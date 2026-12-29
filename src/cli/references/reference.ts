import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { isPosixAbsolutePath } from '#shared/file-access/cross-platform-path'
import { toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import type {
  RuntimeReferenceFindResult,
  RuntimeReferenceListResult
} from '../../shared/workspace-attachments/runtime-reference-contracts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { WorkspaceAttachment } from '../../shared/worktree/types'
import {
  getWorkspaceReferenceIdentifier,
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceQuery
} from '../../shared/workspace-attachments/workspace-reference-identity'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentNonBlankRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { resolveCurrentWorktreeSelector } from '../workspace-selection/workspace-selector'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { printResult } from '../output/command-result-output'
import {
  assertReferenceWritesSupported,
  parseReferenceInputs,
  parseReferenceUrls,
  resolveReferenceInputs
} from './reference-input'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'

// Older hosts may advertise linked-item deltas without supporting reference.*.
async function callReference<Method extends 'reference.list' | 'reference.find'>(
  { client, cwd }: HandlerContext,
  method: Method,
  params: RpcSendParamsExcept<Method, 'worktree'> & { worktree?: string }
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>> {
  try {
    return await client.call<RpcResultByMethod[Method]>(method, params)
  } catch (error) {
    if (!(error instanceof RuntimeClientError)) {
      throw error
    }
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_228)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support reference commands yet. Update Orca on the execution host.'
      )
    }
    // The host sees only the cwd; when workspaces share it, the caller's own workspace decides.
    if (error.code === 'selector_ambiguous' && params.worktree === 'current') {
      const worktree = await resolveCurrentWorktreeSelector(cwd, client)
      return await client.call<RpcResultByMethod[Method]>(method, { ...params, worktree })
    }
    throw error
  }
}

function workspaceTarget({ flags, client, cwd }: HandlerContext, required = true) {
  const selector = required
    ? getRequiredStringFlag(flags, 'worktree')
    : getOptionalStringFlag(flags, 'worktree')
  if (selector !== 'current' && selector !== 'active') {
    const distro = !client.isRemote && getWslCallerDistro(cwd)
    const path = selector?.startsWith('path:') ? selector.slice(5) : selector
    if (distro && path && isPosixAbsolutePath(path) && !path.includes('\\')) {
      // For path: the catalog reads only the distro from cwd and checks rows hidden from worktree.list.
      return { worktree: `path:${path}`, cwd: toWindowsWslUncPath('/', distro) }
    }
    return {
      worktree: selector,
      ...(!client.isRemote && selector?.startsWith('path:') ? { cwd } : {})
    }
  }
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${selector} is a local cwd shortcut. Pass an explicit worktree selector on the remote host.`
    )
  }
  return { worktree: 'current', cwd }
}

function label(item: WorkspaceAttachment): string {
  return (
    item.url ??
    getWorkspaceReferenceIdentifier(item) ??
    `${item.provider}:${item.type}:${item.number}`
  )
}

function formatList(result: RuntimeReferenceListResult): string {
  return result.references.length
    ? result.references.map((item) => `${label(item)}\t${item.key}`).join('\n')
    : 'No linked references.'
}

function formatFind(result: RuntimeReferenceFindResult): string {
  const rows = result.matches.map(({ workspace, reference, agents }) => {
    const targets = agents.map(
      (agent) =>
        `  ${agent.linked ? 'linked' : 'workspace'} ${agent.liveness}${agent.terminal ? ` terminal=${agent.terminal}` : ''}${agent.mailbox ? ` mailbox=${agent.mailbox}` : ''}`
    )
    return [`${workspace.name}\t${workspace.id}\t${label(reference)}`, ...targets].join('\n')
  })
  if (result.truncated) {
    rows.push('More workspaces match. Increase --limit or narrow --repo/--worktree.')
  }
  return rows.join('\n') || 'No matching references.'
}

async function mutateReferences(context: HandlerContext, operation: 'add' | 'remove') {
  const { flags, client, json } = context
  const target = workspaceTarget(context)
  const values = getPresentNonBlankRepeatedStringFlag(flags, 'url')
  const input =
    operation === 'add'
      ? await resolveReferenceInputs(context, parseReferenceInputs(values))
      : parseReferenceUrls(values)
  const keys = operation === 'remove' ? getPresentNonBlankRepeatedStringFlag(flags, 'key') : []
  if (input.length === 0 && keys.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      operation === 'add'
        ? 'Pass at least one full URL or Jira issue key.'
        : 'Pass at least one full URL or --key.'
    )
  }
  await assertReferenceWritesSupported(client)
  const before = await callReference(context, 'reference.list', target)
  const workspace = before.result.worktree
  const workspaceSelector = workspace.identity
    ? `identity:${workspace.identity.key}`
    : `id:${workspace.id}`
  const stored = before.result.references.map(({ key, selected: _selected, ...item }) => ({
    item,
    // Reference keys come from the host, which may run a different build.
    keys: new Set([key, getWorkspaceReferenceIdentity(item)])
  }))
  const base = stored.map(({ item }) => item)
  const isLinked = (key: string) => stored.some(({ keys }) => keys.has(key))
  const requestedKeys = new Set([...input.map(getWorkspaceReferenceIdentity), ...keys])
  const changes = [...requestedKeys].map((key) => {
    const changed = operation === 'add' ? !isLinked(key) : isLinked(key)
    return {
      key,
      operation,
      changed,
      ...(!changed ? { reason: operation === 'add' ? 'already_linked' : 'not_linked' } : {})
    }
  })
  if (changes.some((change) => change.changed)) {
    // Preserve same-URL twins with distinct source contexts when preparing the host's delta merge.
    const linkedItems =
      operation === 'add'
        ? [...base, ...input.filter((item) => !isLinked(getWorkspaceReferenceIdentity(item)))]
        : stored
            .filter(({ keys }) => ![...keys].some((key) => requestedKeys.has(key)))
            .map(({ item }) => item)
    const updates = {
      linkedItemsBase: base,
      linkedItems,
      linkedItemsSelectionChanged: false
    }
    await (workspace.kind === 'folder'
      ? client.call('folderWorkspace.update', {
          folderWorkspaceId: workspace.id.slice('folder:'.length),
          updates
        })
      : client.call('worktree.set', {
          worktree: workspaceSelector,
          ...updates
        }))
  }
  const result = await callReference(context, 'reference.list', {
    worktree: workspaceSelector
  })
  printResult({ ...result, result: { ...result.result, changes } }, json, () =>
    changes
      .map(({ key, changed, reason }) => `${operation}\t${changed ? 'changed' : reason}\t${key}`)
      .join('\n')
  )
}

export const REFERENCE_HANDLERS: Record<string, CommandHandler> = {
  'reference list': async (context) => {
    const result = await callReference(context, 'reference.list', workspaceTarget(context))
    printResult(result, context.json, formatList)
  },
  'reference add': (context) => mutateReferences(context, 'add'),
  'reference remove': (context) => mutateReferences(context, 'remove'),
  'reference find': async (context) => {
    const query = getRequiredStringFlag(context.flags, 'query')
    try {
      parseWorkspaceReferenceQuery(query)
    } catch (error) {
      throw new RuntimeClientError(
        'invalid_argument',
        error instanceof Error ? error.message : 'Invalid reference query.'
      )
    }
    const target = workspaceTarget(context, false)
    const repo = getOptionalStringFlag(context.flags, 'repo')
    if (target.worktree && repo) {
      throw new RuntimeClientError('invalid_argument', 'Pass --worktree or --repo, not both.')
    }
    const result = await callReference(context, 'reference.find', {
      query,
      ...target,
      repo,
      includeArchived: context.flags.get('include-archived') === true,
      limit: getOptionalPositiveIntegerFlag(context.flags, 'limit')
    })
    printResult(result, context.json, formatFind)
  }
}
