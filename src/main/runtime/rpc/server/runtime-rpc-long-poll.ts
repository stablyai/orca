import { FOLLOW_UP_MESSAGE_TYPES } from '../../orchestration/db/dispatch-context/worker-follow-up-plan'
import { localWorkerPolicyEnabled } from '../../orchestration/local-worker-policy'
import type { RpcRequest } from '../core'
import '../../../../shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/orca-session-address-prefix'

export const KEEPALIVE_INTERVAL_MS = 10_000

// Reserve half the 32 connections for short RPCs; overflow returns runtime_busy (design §7).
export const LONG_POLL_CAP = 16
// Agent waits keep their own bounded pool so waiting on chats cannot starve terminal/ask/browser-host polls.
export const AGENT_WAIT_LONG_POLL_CAP = 16

// Ask may block for minutes; reserve half the long-poll budget so waiting workers cannot starve other clients.
export const ASK_LONG_POLL_SHARE = 0.5
// Eight host slots allow two paired desktops to overlap four hosts each.
export const BROWSER_HOST_LONG_POLL_SHARE = 0.5
// Asks plus permanent hosts leave the prior quarter-budget reservation for waits.
export const SPECIALIZED_LONG_POLL_SHARE = 0.75

// Ask shares abort/keepalive wiring with a sub-cap; agent-wait has its own pool and skips local keepalives.
export type RuntimeLongPollClass = 'ask' | 'browser-host' | 'wait' | 'agent-wait'

// One long-poll classifier owns admission, abort and keepalive (design §3.1).
export function classifyRuntimeLongPoll(request: RpcRequest): RuntimeLongPollClass | null {
  // A removal that also destroys its recipe environment waits on that environment's Git removal and
  // the recipe's destroy step; other removals stay short calls.
  if (
    request.method === 'worktree.rm' &&
    typeof request.params === 'object' &&
    request.params !== null &&
    'destroyHost' in request.params &&
    request.params.destroyHost === true
  ) {
    return 'wait'
  }
  // Worker readiness plus prompt verification can take 90–110s; keep Unix and Windows pipe connections alive.
  if (request.method === 'orchestration.workerStart') {
    return 'wait'
  }
  // Only dispatch mail that can create a follow-up needs a cancellable memory wait.
  if (localWorkerPolicyEnabled() && request.method === 'orchestration.send') {
    const params = request.params
    if (
      typeof params === 'object' &&
      params !== null &&
      'to' in params &&
      typeof params.to === 'string' &&
      params.to.startsWith('dispatch:') &&
      (!('type' in params) || FOLLOW_UP_MESSAGE_TYPES.some((type) => type === params.type))
    ) {
      return 'wait'
    }
  }
  if (
    localWorkerPolicyEnabled() &&
    (request.method === 'agent.launch' || request.method === 'agent.launchReplay')
  ) {
    return 'wait'
  }
  // Prompts wait for readiness; workspace creates can also wait a minute for setup without a prompt.
  if (
    (request.method === 'agent.launch' || request.method === 'agent.launchReplay') &&
    typeof request.params === 'object' &&
    request.params !== null &&
    (('prompt' in request.params && request.params.prompt !== undefined) ||
      ('target' in request.params &&
        typeof request.params.target === 'object' &&
        request.params.target !== null &&
        'kind' in request.params.target &&
        request.params.target.kind === 'create-worktree'))
  ) {
    return 'wait'
  }
  // Chat inject may wait 60s for acceptance and needs keepalive past 30s idle; terminal inject stays a short RPC.
  if (
    request.method === 'orchestration.dispatch' &&
    typeof request.params === 'object' &&
    request.params !== null &&
    'inject' in request.params &&
    request.params.inject === true &&
    'to' in request.params &&
    typeof request.params.to === 'string' &&
    request.params.to.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
  ) {
    return 'wait'
  }
  if (request.method === 'browser.clientHost.attach') {
    return 'browser-host'
  }
  if (request.method === 'terminal.wait') {
    return 'wait'
  }
  if (request.method === 'agent.wait') {
    return 'agent-wait'
  }
  // Prompt submission waits for lifecycle verification; keep the socket alive.
  if (
    request.method === 'terminal.send' &&
    typeof request.params === 'object' &&
    request.params !== null &&
    (request.params as { agentPrompt?: unknown }).agentPrompt === true
  ) {
    return 'wait'
  }
  // Ask blocks by default up to 600s; keepalive avoids idle timeout and disconnect abort releases the waiter.
  if (request.method === 'orchestration.ask') {
    return 'ask'
  }
  if (request.method === 'orchestration.check') {
    const params = request.params as { wait?: unknown } | undefined
    return params?.wait === true ? 'wait' : null
  }
  return null
}
