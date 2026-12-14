import { FLEET_DASHBOARD_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FLEET_HISTORY_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import { SAMPLE_HISTORY, SAMPLE_NOW_MS, SAMPLE_SNAPSHOT } from './fleet-sample-fixture-data'

// How the made-up sample fleet answers a Fleet surface's runtime reads in fixtures.
export const SAMPLE_LOCAL_CAPABILITIES = [
  FLEET_DASHBOARD_RUNTIME_CAPABILITY,
  FLEET_HISTORY_RUNTIME_CAPABILITY
]

function psAgent(key: string, agentType: string, name: string, state: string, minutesAgo: number) {
  return {
    paneKey: key,
    state,
    agentType,
    conversationName: name,
    stateStartedAt: SAMPLE_NOW_MS - minutesAgo * 60_000
  }
}

/** This computer's own agents, as its worktree.ps lists them. */
export const SAMPLE_LOCAL_PS = {
  worktrees: [
    {
      displayName: 'flaky-test-hunt',
      agents: [
        psAgent('p1', 'claude', 'Find the flaky checkout test', 'working', 3),
        psAgent('p2', 'codex', 'Bisect the CI timeout', 'idle', 40)
      ]
    },
    {
      displayName: 'checkout-redesign',
      agents: [
        psAgent('p3', 'claude', 'Plan the checkout redesign', 'waiting', 2),
        psAgent('p4', 'claude', 'Sketch the payment step', 'idle', 55)
      ]
    },
    {
      displayName: 'api-rate-limits',
      agents: [
        psAgent('p5', 'codex', 'Rate limit design notes', 'idle', 70),
        psAgent('p6', 'claude', 'Read the gateway config', 'idle', 95)
      ]
    }
  ]
}

/** Renders desktop branches as on a Mac, so the picker says "This Mac". */
export function pretendMacUserAgent(): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    get: () =>
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36'
  })
}

type RuntimeCall = { method: string; params?: Record<string, unknown> }

/** Answers the fleet reads a Fleet surface makes on this computer's runtime. */
export function stubSampleFleetRuntime(
  extra: (call: RuntimeCall) => unknown = () => undefined
): void {
  const runtime: unknown = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...(typeof runtime === 'object' ? runtime : {}),
    getStatus: async () => ({ capabilities: SAMPLE_LOCAL_CAPABILITIES }),
    call: async (call: RuntimeCall) => {
      const answered = extra(call)
      if (answered !== undefined) {
        return { ok: true, result: answered }
      }
      if (call.method === 'orchestration.fleetSnapshot') {
        return { ok: true, result: SAMPLE_SNAPSHOT }
      }
      if (call.method === 'worktree.ps') {
        return { ok: true, result: SAMPLE_LOCAL_PS }
      }
      if (call.method === 'orchestration.fleetHistory') {
        return { ok: true, result: SAMPLE_HISTORY }
      }
      return { ok: false, error: { code: 'method_not_found', message: call.method } }
    },
    subscribe: async () => ({ ok: false, error: { code: 'method_not_found', message: 'x' } })
  })
}
