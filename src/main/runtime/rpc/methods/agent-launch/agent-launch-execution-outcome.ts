import {
  AGENT_LAUNCH_TAB_CLOSED_CODE,
  AgentLaunchTabClosedError
} from '../../../../../shared/agent-launch/contracts/agent-launch-tab-closed'
import {
  WorktreeCreateCollisionError,
  WORKTREE_CREATE_COLLISION_CODE
} from '../../../../../shared/new-workspace/worktree-create-collision'
import type { RpcContext } from '../../core'
import { markEffectFreeRefusal } from '../../responses/effect-free-refusal'
import { readsAgentLaunchTabClosed, type AgentLaunchRefusal } from './agent-launch-replay'
import type { EarlyAgentLaunchTab } from './agent-launch-tab-publication'
import { CREATED_WORKSPACE_MODEL_REFUSAL } from '#shared/agent-launch/contracts/agent-launch-replay-refusal'
import { CreatedWorkspaceModelRefusal } from '../../../workspaces/startup/worktree-model-startup-refusal'
import { agentLaunchFailureCode } from './agent-launch-failure-code'

export class AgentLaunchExecutionError extends Error {
  constructor(
    cause: unknown,
    /** Decided by the executing launch: a recorded code proves no effects; later readers cannot re-derive that proof. */
    readonly failureCode: string | null
  ) {
    super('agent_session_operation_unknown', { cause })
  }

  get failedWithoutEffects(): boolean {
    return this.failureCode !== null
  }
}

/** A replayed refusal, in the words it was refused with when its record kept them. */
export function agentLaunchRefusalError(refusal: AgentLaunchRefusal): Error {
  if (refusal.code === CREATED_WORKSPACE_MODEL_REFUSAL) {
    return Object.assign(new Error(refusal.message), {
      code: 'agent_session_operation_unknown',
      data: { effectsApplied: true, launchOutcome: CREATED_WORKSPACE_MODEL_REFUSAL }
    })
  }
  const error = Object.assign(new Error(refusal.said ?? refusal.code), { code: refusal.code })
  // Other recorded messages come from launches that failed without effects.
  if (refusal.said !== undefined) {
    markEffectFreeRefusal(error)
  }
  return error
}

export function settleQuietly(settlement: Promise<void>): Promise<void> {
  return settlement.catch((error: unknown) => {
    console.warn('[agent-launch] the launch settled, its operation row did not', error)
  })
}

/** Tell an early pane whether launch failed definitively or its start remains unconfirmed. */
export async function withEarlyTab<T>(
  early: EarlyAgentLaunchTab | null,
  run: () => Promise<T>
): Promise<T> {
  try {
    const result = await run()
    early?.finish()
    return result
  } catch (error) {
    early?.finish(
      error instanceof AgentLaunchExecutionError ? error.failureCode : agentLaunchFailureCode(error)
    )
    throw error
  }
}

/** Use the definite tab-closed answer only for callers that understand it; older callers retain uncertainty. */
export function agentLaunchTabClosedAnswer(context: RpcContext): Error {
  return readsAgentLaunchTabClosed(context)
    ? Object.assign(new Error(AGENT_LAUNCH_TAB_CLOSED_CODE), { code: AGENT_LAUNCH_TAB_CLOSED_CODE })
    : new Error('agent_session_operation_unknown')
}

/** What agent.launchReplay answers for a failed launch; nested failures cannot authorize another workspace. */
export function agentLaunchReplayAnswer(error: unknown, context: RpcContext): unknown {
  if (!(error instanceof AgentLaunchExecutionError)) {
    return error
  }
  if (error.cause instanceof CreatedWorkspaceModelRefusal) {
    return error.cause
  }
  if (error.cause instanceof WorktreeCreateCollisionError) {
    return Object.assign(new Error(error.cause.message, { cause: error.cause }), {
      code: WORKTREE_CREATE_COLLISION_CODE
    })
  }
  if (error.cause instanceof AgentLaunchTabClosedError) {
    return agentLaunchTabClosedAnswer(context)
  }
  return error.failedWithoutEffects
    ? markEffectFreeRefusal(error.cause)
    : new Error('agent_session_operation_unknown', { cause: error.cause })
}

/** Stop any spawned agent and record tab-closed for this launch and every retry; throws the caller-compatible answer. */
export async function settleLaunchWhoseTabWasClosed(
  context: RpcContext,
  early: EarlyAgentLaunchTab,
  admission: { fail: (code: string) => Promise<void> }
): Promise<never> {
  const handle = context.runtime.parts.records.getTerminalHandleForPaneKey(early.paneKey)
  if (handle) {
    await context.runtime.parts.tabClose.closeTerminal(handle).catch(() => {})
  }
  await settleQuietly(admission.fail(AGENT_LAUNCH_TAB_CLOSED_CODE))
  throw new AgentLaunchExecutionError(new AgentLaunchTabClosedError(), AGENT_LAUNCH_TAB_CLOSED_CODE)
}
