import type { ManagedRuntimeInstallState } from '#shared/agent-launch/installation/managed-runtime-install'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  createRevisionedHostStateStore,
  type RevisionedHostSnapshot
} from '../observations/revisioned-host-state-store'
import { isSharedBotEnvironment } from '../shared-bot-hosts/shared-bot-environment'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '../../rpc/subscriptions/runtime-rpc-subscribe'

/**
 * What each host says about the runtime it installs for an agent, one entry per host runtime
 * instance and agent, so Settings and a chat read the same answer.
 */

export type ManagedRuntimeInstallSubject = {
  target: RuntimeClientTarget
  /** The paired host's runtime that answers; null for the local runtime. */
  runtimeId: string | null
  agent: string
}

export type ManagedRuntimeInstallSnapshot = RevisionedHostSnapshot<ManagedRuntimeInstallState>

const hostAgentKey = ({ target, agent }: ManagedRuntimeInstallSubject): string =>
  `${target.kind === 'local' ? '' : target.environmentId}\u0000${agent}`

const installs = createRevisionedHostStateStore<
  ManagedRuntimeInstallSubject,
  ManagedRuntimeInstallState
>({
  key: (subject) => `${hostAgentKey(subject)}\u0000${subject.runtimeId ?? ''}`,
  hostKey: hostAgentKey,
  subscribe: async ({ target, agent }, handlers) => {
    // A shared bot's computer keeps its installs to its owner: unread without a call or a retry.
    if (target.kind === 'environment' && isSharedBotEnvironment(target.environmentId)) {
      handlers.onLost?.()
      return { unsubscribe: () => {} }
    }
    return subscribeRuntimeRpc(target, 'managedRuntime.subscribe', { agent }, handlers)
  }
})

export const readManagedRuntimeInstall = installs.read
/** Subscribes while at least one shown surface observes this subject. Returns the release. */
export const observeManagedRuntimeInstall = installs.observe
/** Resubscribes a lost stream at once, e.g. when the host answers again after an outage. */
export const wakeManagedRuntimeInstall = installs.wake
export const subscribeManagedRuntimeInstalls = installs.subscribe

function callHost<Method extends Extract<TypedReplyMethod, `managedRuntime.${string}`>>(
  subject: ManagedRuntimeInstallSubject,
  method: Method,
  // The host may name a program this version does not know.
  params: Omit<RpcSendParamsExcept<Method, 'program'>, 'agent'>
): Promise<RpcResultByMethod[Method]> {
  return callRuntimeRpc<RpcResultByMethod[Method]>(
    subject.target,
    method,
    { agent: subject.agent, ...params },
    subject.runtimeId ? { expectedEnvironmentRuntimeId: subject.runtimeId } : {}
  )
}

/** The program the shown status describes, so an action never lands on another the host now
 *  prefers; only hosts that name it accept it. */
function shownProgram(subject: ManagedRuntimeInstallSubject): { program?: string } {
  const shown = installs.read(subject)
  return shown.kind === 'known' && shown.state.program ? { program: shown.state.program } : {}
}

/** Starts, or joins, the host's install; rejects with the host's refusal. */
export function installManagedRuntime(subject: ManagedRuntimeInstallSubject): Promise<void> {
  return installs.applyReply(subject, () =>
    callHost(subject, 'managedRuntime.install', shownProgram(subject))
  )
}

/** Resolves once the run has unwound; the subscription shows its outcome. */
export async function cancelManagedRuntimeInstall(
  subject: ManagedRuntimeInstallSubject,
  operationId: string
): Promise<void> {
  await callHost(subject, 'managedRuntime.cancel', { operationId })
}

/** Starts, or joins, the host's removal; it fails, keeping the files, while anything may run them. */
export function removeManagedRuntime(subject: ManagedRuntimeInstallSubject): Promise<void> {
  return installs.applyReply(subject, () =>
    callHost(subject, 'managedRuntime.remove', shownProgram(subject))
  )
}
