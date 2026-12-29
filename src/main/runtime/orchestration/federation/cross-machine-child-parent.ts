import type { RuntimeBotsPart } from '../../agent-session/runtime-bots-part'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { RuntimeProjectsPart } from '../../repositories/runtime-projects-part'
import type { OrchestrationEntryCaller } from '../addressing/orchestration-caller-identity'
import { OrchestrationError } from '../orchestration-error'
import { readCallerStoreInstallationId } from '../../hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import type { CrossStoreParentRef } from '#shared/worktree/lineage-types'
import type { WorkspaceBotOwner } from '#shared/worktree/types'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import {
  resolveDispatchCallerWorktreeId,
  type DispatchCallerWorkspaceRuntime
} from '../../rpc/methods/orchestration/orchestration-caller-workspace'

const sessionIdOf = (from: string): string | undefined =>
  from.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? from.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    : undefined

/** Durable `botOwner` for the actor on this machine starting a worker on a paired server. */
export async function resolveCrossMachineActorBotOwner(
  runtime: DispatchCallerWorkspaceRuntime & {
    parts: { bots: Pick<RuntimeBotsPart, 'resolveActorBotOwner'> }
  },
  from: string,
  callerSession: OrchestrationEntryCaller | undefined
): Promise<WorkspaceBotOwner | undefined> {
  const callerId = await resolveDispatchCallerWorktreeId(runtime, from, callerSession).catch(
    () => undefined
  )
  return callerId ? runtime.parts.bots.resolveActorBotOwner(callerId, sessionIdOf(from)) : undefined
}

/** Cross-machine parent (`new-child`) and durable `botOwner` (`new-child` / `new-top-level`) for `--on <server>`. */
export async function resolveRemoteOwnedWorktreeLinkage(
  runtime: DispatchCallerWorkspaceRuntime & {
    parts: {
      bots: Pick<RuntimeBotsPart, 'resolveActorBotOwner'>
      host: Pick<RuntimeHostPart, 'getRuntimeId'>
    }
  },
  projects: Pick<RuntimeProjectsPart, 'resolveCallerParentForAnotherStore'>,
  worktree: string | undefined,
  from: string,
  callerSession: OrchestrationEntryCaller | undefined
): Promise<{ crossStoreParent?: CrossStoreParentRef; botOwner?: WorkspaceBotOwner }> {
  if (worktree === 'new-child') {
    const child = await resolveCrossMachineChildParent(runtime, projects, from, callerSession)
    return {
      crossStoreParent: child.parent,
      ...(child.botOwner ? { botOwner: child.botOwner } : {})
    }
  }
  if (worktree === 'new-top-level') {
    const botOwner = await resolveCrossMachineActorBotOwner(runtime, from, callerSession)
    return botOwner ? { botOwner } : {}
  }
  return {}
}

/**
 * `--on <server> --worktree new-child`: the server's new worktree nests under the coordinator's
 * workspace on this machine, by the same verified ref the CLI's caller auto-nest builds.
 */
export async function resolveCrossMachineChildParent(
  runtime: DispatchCallerWorkspaceRuntime & {
    parts: { host: Pick<RuntimeHostPart, 'getRuntimeId'> }
  },
  projects: Pick<RuntimeProjectsPart, 'resolveCallerParentForAnotherStore'>,
  from: string,
  callerSession: OrchestrationEntryCaller | undefined
): Promise<{ parent: CrossStoreParentRef; botOwner?: WorkspaceBotOwner }> {
  // Orchestration's caller authority picks the workspace; the shared builder verifies and names it.
  const callerId = await resolveDispatchCallerWorktreeId(runtime, from, callerSession)
  const callerAgentSessionId = sessionIdOf(from)
  const resolved = await projects.resolveCallerParentForAnotherStore(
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
  return { parent: resolved.parent, ...(resolved.botOwner ? { botOwner: resolved.botOwner } : {}) }
}
