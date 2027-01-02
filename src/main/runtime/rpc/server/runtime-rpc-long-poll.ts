import type { RpcRequest } from '../core'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'

export const KEEPALIVE_INTERVAL_MS = 10_000

// One local or paired connection can carry many calls, so socket limits cannot bound what it holds.
export const LONG_POLLS_PER_CONNECTION_CAP = 512
// Agent waits reread their chat's journal on every change, so they keep a bounded pool.
export const AGENT_WAIT_LONG_POLL_CAP = 16

// A held 'wait' is an idle in-memory waiter: no host-wide cap. agent-wait has its own pool and skips local keepalives.
export type RuntimeLongPollClass = 'wait' | 'agent-wait'

// One long-poll classifier owns admission, abort and keepalive.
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
    return 'wait'
  }
  if (request.method === 'terminal.wait' || request.method === 'terminal.waitForSetup') {
    return 'wait'
  }
  // A dropped connection aborts the wait, which withdraws the requester's open card.
  if (request.method === 'secretRequests.wait') {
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
    return 'wait'
  }
  if (request.method === 'orchestration.check') {
    const params = request.params as { wait?: unknown } | undefined
    return params?.wait === true ? 'wait' : null
  }
  return null
}
