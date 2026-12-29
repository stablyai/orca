import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeBotsPart } from '../../agent-session/runtime-bots-part'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { WorkspaceLookupsPart } from '../../workspaces/catalog/workspace-lookups-part'
import type { RuntimeProjectsPart } from '../../repositories/runtime-projects-part'
import type { OrchestrationEntryCaller } from '../addressing/orchestration-caller-identity'
import { OrchestrationError } from '../orchestration-error'
import { readCallerStoreInstallationId } from '../../hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import type { CrossStoreParentRef } from '../../../../shared/worktree/lineage-types'
import type { WorkspaceBotOwner } from '../../../../shared/worktree/types'
import { supportsCrossStoreLineage } from '../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/orca-session-address-prefix'
import {
  resolveDispatchCallerWorktreeId,
  type DispatchCallerWorkspaceRuntime
} from '../../rpc/methods/orchestration/orchestration-caller-workspace'

const sessionIdOf = (from: string): string | undefined =>
  from.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? from.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    : undefined

/**
 * The parent a `--on <server>` worktree nests under on this machine: the coordinator's workspace
 * for `new-child`, while `new-top-level` stays unnested and carries its durable `botOwner` stamp.
 * A server without cross-machine parents still gets the worker, as a top-level worktree with a warning.
 */
export async function resolveFederatedChildParent(args: {
  runtime: DispatchCallerWorkspaceRuntime &
    Pick<OrcaRuntimeService, 'resolveActorBotOwner'> & {
      parts: {
        bots: Pick<RuntimeBotsPart, 'records'>
        host: Pick<RuntimeHostPart, 'getRuntimeId'>
        catalog: Pick<WorkspaceLookupsPart, 'showManagedWorktree'>
      }
    }
  projects: Pick<RuntimeProjectsPart, 'resolveCallerParentForAnotherStore'>
  worktree: 'new-child' | 'new-top-level'
  from: string
  callerSession: OrchestrationEntryCaller | undefined
  serverCapabilities: readonly string[] | undefined
  serverName: string
}): Promise<
  | {
      crossStoreParent: CrossStoreParentRef
      crossStoreParentInferredFrom: 'orchestration-context'
      botOwner?: WorkspaceBotOwner
    }
  | { warning: string; botOwner?: WorkspaceBotOwner }
  | { botOwner: WorkspaceBotOwner }
  | undefined
> {
  const { runtime } = args
  const topLevel = args.worktree === 'new-top-level'
  // Orchestration's caller authority picks the workspace; the shared builder verifies and names it.
  // A caller it can't place starts top-level, as new-top-level always did.
  const callerId = await resolveDispatchCallerWorktreeId(
    runtime,
    args.from,
    args.callerSession
  ).catch((error: unknown) => {
    if (topLevel) {
      return undefined
    }
    throw error
  })
  if (callerId === undefined) {
    return undefined
  }
  const callerAgentSessionId = sessionIdOf(args.from)
  const readActorOwner = async () =>
    runtime.resolveActorBotOwner
      ? await runtime.resolveActorBotOwner(callerId, callerAgentSessionId).catch(() => undefined)
      : undefined
  if (topLevel) {
    const botOwner = await readActorOwner()
    return botOwner ? { botOwner: { ...botOwner, placement: 'top-level' } } : undefined
  }
  const notNested = async (why: string) => {
    const [name, botOwner] = await Promise.all([
      runtime.parts.catalog
        .showManagedWorktree(`id:${callerId}`)
        .then((worktree) => worktree.displayName || worktree.id)
        .catch(() => callerId),
      readActorOwner()
    ])
    return {
      warning: `Not nested under ${name}: ${why}, so the worktree was created top-level.`,
      ...(botOwner ? { botOwner } : {})
    }
  }
  if (!supportsCrossStoreLineage(args.serverCapabilities)) {
    return notNested(`${args.serverName} needs an Orca update to nest across machines`)
  }
  const resolved = await args.projects.resolveCallerParentForAnotherStore(
    {
      envParentWorkspace: `id:${callerId}`,
      ...(callerAgentSessionId ? { callerAgentSessionId } : {})
    },
    await readCallerStoreInstallationId(
      runtime.parts.host.getRuntimeId(),
      getCanonicalUserDataPath()
    )
  )
  if ('reason' in resolved) {
    throw new OrchestrationError(
      'invalid_argument',
      `--worktree new-child can't nest under this workspace: ${resolved.reason} Use --worktree new-top-level.`
    )
  }
  return {
    crossStoreParent: resolved.parent,
    crossStoreParentInferredFrom: 'orchestration-context',
    ...(resolved.botOwner ? { botOwner: resolved.botOwner } : {})
  }
}

/** The attach fields for a resolved parent; older servers strip the source and record a CLI parent. */
export function federatedAttachParent(
  childParent: Awaited<ReturnType<typeof resolveFederatedChildParent>>
): {
  crossStoreParent?: CrossStoreParentRef
  crossStoreParentInferredFrom?: 'orchestration-context'
  botOwner?: WorkspaceBotOwner
} {
  if (!childParent) {
    return {}
  }
  const botOwner = childParent.botOwner ? { botOwner: childParent.botOwner } : {}
  return 'crossStoreParent' in childParent
    ? {
        crossStoreParent: childParent.crossStoreParent,
        crossStoreParentInferredFrom: childParent.crossStoreParentInferredFrom,
        ...botOwner
      }
    : botOwner
}
