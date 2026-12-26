import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type {
  CrossStoreInferredSource,
  CrossStoreParentRef
} from '../../shared/worktree/lineage-types'
import type { WorkspaceBotOwner } from '../../shared/worktree/types'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  assertFolderParentSetSupported,
  supportsCrossStoreLineage
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { errorMessage } from '../../shared/errors/error-message'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveWorktreeCreateCwdContext } from '../workspace-selection/workspace-selector'
import { mayNameFolderWorkspace } from '../workspace-selection/folder-workspace-selector'
import { parentCwdNextSteps, withWorktreeSelectorRecovery } from './worktree-selector-recovery'
import { getOptionalParentSelector } from '../workspace-selection/caller-folder-workspace'
import { getEnvParentWorkspace, type CreateParentSelector } from './worktree-create-parent-selector'
import {
  resolveCrossEnvironmentParentWithOwner,
  resolveCrossEnvironmentSetParent,
  resolveParentEnvironment
} from './worktree-parent-environment'

const CALLER_PARENT_INFERENCE_BUDGET_MS = 3_000

/** This machine's own Orca, where a caller-relative parent (active, current, this terminal) lives. */
export function callerOrcaClient(client: RuntimeClient): RuntimeClient {
  return client.isRemote ? new RuntimeClient(client.userDataPath, undefined, null, null) : client
}

function serverLabel(client: RuntimeClient): string {
  return client.environmentSelector ?? 'the connected server'
}

/** `worktree create`'s parent fields. A parent in another environment (--parent-environment, or
 * active/current against a server) is sent as a verified cross-store ref; with no parent flag, the
 * caller's own workspace is inferred on this machine's Orca. */
export async function resolveCreateParentFields(
  client: RuntimeClient,
  args: {
    explicitParent: CreateParentSelector
    inferredParent: string | undefined
    cwd: string
    flags: Map<string, string | boolean>
    cwdContext: { parentWorktree?: { selector: string }; parentAmbiguous?: true }
    callerTerminalHandle: string | undefined
    noParent: boolean
  }
): Promise<Record<string, unknown>> {
  const { explicitParent, inferredParent, cwdContext, noParent } = args
  if (explicitParent.parentEnvironment) {
    const { crossStoreParent, parentBotOwner } = await resolveCrossEnvironmentParentWithOwner(
      client,
      {
        flags: args.flags,
        cwd: args.cwd,
        environment: explicitParent.parentEnvironment
      }
    )
    const callerAgentSessionId = readInjectedAgentSessionId()
    const botOwner =
      client.isRemote && crossStoreParent.botOwned
        ? await resolveRemoteExplicitParentBotOwner(client, crossStoreParent, parentBotOwner, {
            envParentWorkspace: getEnvParentWorkspace(),
            callerTerminalHandle: args.callerTerminalHandle,
            ...(callerAgentSessionId ? { callerAgentSessionId } : {})
          })
        : undefined
    return { crossStoreParent, noParent, ...(botOwner ? { botOwner } : {}) }
  }
  const targetParent = {
    parentWorktree: explicitParent.parentWorktree,
    // The runtime classifies path:/name: parents by kind; older runtimes strip this.
    ...(explicitParent.parentWorktree && mayNameFolderWorkspace(explicitParent.parentWorktree)
      ? { matchFolderWorkspaces: true }
      : {}),
    ...(explicitParent.parentWorkspace ? { parentWorkspace: explicitParent.parentWorkspace } : {}),
    noParent
  }
  if (client.isRemote) {
    const callerAgentSessionId = readInjectedAgentSessionId()
    const inferParent =
      !explicitParent.parentWorktree && !explicitParent.parentWorkspace && !noParent
    const caller = {
      envParentWorkspace: inferParent ? inferredParent : getEnvParentWorkspace(),
      callerTerminalHandle: args.callerTerminalHandle,
      ...(callerAgentSessionId ? { callerAgentSessionId } : {})
    }
    return {
      ...targetParent,
      ...(inferParent
        ? await inferCallerCrossStoreParent(client, caller, args.cwd)
        : noParent
          ? await resolveRemoteNoParentBotOwner(client, caller)
          : {})
    }
  }
  return {
    ...targetParent,
    ...(inferredParent ? { envParentWorkspace: inferredParent } : {}),
    ...(cwdContext.parentWorktree ? { cwdParentWorktree: cwdContext.parentWorktree.selector } : {}),
    // Older hosts ignore the observation and keep this first-row cwd parent.
    ...(cwdContext.parentAmbiguous ? { cwdParentAmbiguous: cwdContext.parentAmbiguous } : {}),
    callerTerminalHandle: args.callerTerminalHandle
  }
}

type RemoteCallerContext = {
  envParentWorkspace?: string
  callerTerminalHandle?: string
  callerAgentSessionId?: string
}

/** No parent flag against a server: this machine's Orca resolves the caller's env, terminal and cwd
 * context exactly as its same-machine create would. Short of a valid parent it creates unnested with
 * one note, and noParent keeps the server's own create-time inference from nesting it anyway. */
async function inferCallerCrossStoreParent(
  client: RuntimeClient,
  context: RemoteCallerContext,
  cwd: string
): Promise<Record<string, unknown>> {
  // Optional nesting must not hold up the server create behind a stalled Orca on this machine.
  const startedAt = Date.now()
  const local = new RuntimeClient(
    client.userDataPath,
    CALLER_PARENT_INFERENCE_BUDGET_MS,
    null,
    null
  )
  let localTimedOut = false
  // No Orca running here, or cwd outside its workspaces: no cwd context.
  const cwdContext = await resolveWorktreeCreateCwdContext(cwd, local, false).catch(
    (error: unknown): Awaited<ReturnType<typeof resolveWorktreeCreateCwdContext>> => {
      localTimedOut = error instanceof RuntimeClientError && error.code === 'runtime_timeout'
      return {}
    }
  )
  if (
    !context.envParentWorkspace &&
    !context.callerTerminalHandle &&
    !context.callerAgentSessionId &&
    !cwdContext.parentWorktree
  ) {
    return {}
  }
  const notNested = (reason: string): Record<string, unknown> => {
    console.error(`note: not nested: ${reason}`)
    return { noParent: true }
  }
  // The budget is this machine's: time spent on the server's status doesn't count.
  const remainingMs = CALLER_PARENT_INFERENCE_BUDGET_MS - (Date.now() - startedAt)
  if (localTimedOut || remainingMs <= 0) {
    return notNested("this machine's Orca didn't answer in time.")
  }
  try {
    const status = (await client.call<RuntimeStatus>('status.get')).result
    if (!supportsCrossStoreLineage(status.capabilities)) {
      return notNested(`${serverLabel(client)} needs an Orca update to nest across machines.`)
    }
    const resolved = (
      await local.call<
        | {
            parent: CrossStoreParentRef
            source: CrossStoreInferredSource
            botOwner?: WorkspaceBotOwner
          }
        | { reason: string }
      >(
        'worktree.resolveCallerParent',
        {
          ...context,
          cwdParentWorktree: cwdContext.parentWorktree?.selector,
          ...(cwdContext.parentAmbiguous ? { cwdParentAmbiguous: true } : {})
        },
        { timeoutMs: remainingMs }
      )
    ).result
    if ('reason' in resolved) {
      return notNested(resolved.reason)
    }
    return {
      crossStoreParent: resolved.parent,
      crossStoreParentInferredFrom: resolved.source,
      ...(resolved.botOwner ? { botOwner: resolved.botOwner } : {})
    }
  } catch (error) {
    return notNested(errorMessage(error))
  }
}

/** Remote explicit `--parent-worktree ... --parent-environment ...`: preserve the calling bot chat's owner stamp when parenting under that same bot (#70885). */
async function resolveRemoteExplicitParentBotOwner(
  client: RuntimeClient,
  crossStoreParent: CrossStoreParentRef,
  parentBotOwner: WorkspaceBotOwner | undefined,
  ctx: RemoteCallerContext
): Promise<WorkspaceBotOwner | undefined> {
  if (!ctx.envParentWorkspace && !ctx.callerTerminalHandle && !ctx.callerAgentSessionId) {
    return undefined
  }
  const ms = CALLER_PARENT_INFERENCE_BUDGET_MS
  const local = new RuntimeClient(client.userDataPath, ms, null, null)
  const resolved = await local
    .call<{ parent: CrossStoreParentRef; botOwner?: WorkspaceBotOwner } | { reason: string }>(
      'worktree.resolveCallerParent',
      ctx,
      { timeoutMs: ms }
    )
    .then(
      (res) => res.result,
      () => null
    )
  if (!resolved || 'reason' in resolved || !resolved.botOwner) {
    return undefined
  }
  const sameParentWorkspace =
    resolved.parent.installationId === crossStoreParent.installationId &&
    resolved.parent.workspaceKey === crossStoreParent.workspaceKey
  const sameBotOwner =
    parentBotOwner !== undefined &&
    parentBotOwner.installationId === resolved.botOwner.installationId &&
    parentBotOwner.botId === resolved.botOwner.botId
  if (!sameParentWorkspace && !sameBotOwner) {
    return undefined
  }
  const { placement: _placement, ...explicitOwner } = resolved.botOwner
  return explicitOwner
}

/** Remote `--no-parent`: carry durable `botOwner` with `placement: 'top-level'` when an agent runs it. */
async function resolveRemoteNoParentBotOwner(
  client: RuntimeClient,
  ctx: RemoteCallerContext
): Promise<Record<string, unknown>> {
  if (!ctx.envParentWorkspace && !ctx.callerTerminalHandle && !ctx.callerAgentSessionId) {
    return {}
  }
  const ms = CALLER_PARENT_INFERENCE_BUDGET_MS
  const local = new RuntimeClient(client.userDataPath, ms, null, null)
  const r = await local
    .call<{ botOwner?: WorkspaceBotOwner } | { reason: string }>(
      'worktree.resolveCallerParent',
      ctx,
      { timeoutMs: ms }
    )
    .then(
      (res) => res.result,
      () => null
    )
  if (!r || 'reason' in r || !r.botOwner) {
    return {}
  }
  const { originChatSessionId: _origin, ...owner } = r.botOwner
  return { botOwner: { ...owner, placement: 'top-level' as const } }
}

/** `worktree set`'s parent; one in another environment is sent as a verified cross-store ref. */
export async function resolveSetParentFields(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<{
  crossStoreParent?: CrossStoreParentRef
  botOwner?: WorkspaceBotOwner
  parentWorktree?: string
  matchFolderWorkspaces?: true
  takeBotOwnership?: true
}> {
  const environment = await resolveParentEnvironment(flags, client)
  if (environment) {
    return await resolveCrossEnvironmentSetParent(client, { flags, cwd, environment })
  }
  const raw = getOptionalStringFlag(flags, 'parent-worktree')
  const rawKey = raw?.startsWith('id:') ? raw.slice('id:'.length) : raw
  if (rawKey && parseWorkspaceKey(rawKey)?.type === 'folder') {
    return {
      parentWorktree: await assertFolderParentSetSupportedBy(client, rawKey),
      takeBotOwnership: true
    }
  }
  const parentWorktree = await withWorktreeSelectorRecovery(
    getOptionalParentSelector(flags, cwd, client),
    parentCwdNextSteps(raw),
    raw
  )
  if (parentWorktree && parseWorkspaceKey(parentWorktree)?.type === 'folder') {
    return {
      parentWorktree: await assertFolderParentSetSupportedBy(client, parentWorktree),
      takeBotOwnership: true
    }
  }
  return parentWorktree && mayNameFolderWorkspace(parentWorktree)
    ? { parentWorktree, matchFolderWorkspaces: true, takeBotOwnership: true }
    : { parentWorktree }
}

/** An older host refuses a folder parent as "not found"; say it needs an update instead. */
async function assertFolderParentSetSupportedBy(
  client: RuntimeClient,
  folderKey: string
): Promise<string> {
  const status = (await client.call<RuntimeStatus>('status.get')).result
  assertFolderParentSetSupported(status.capabilities, client.environmentSelector ?? 'this machine')
  return folderKey
}
