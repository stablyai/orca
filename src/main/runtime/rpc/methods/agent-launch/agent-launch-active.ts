// The replay-safe launches running on each runtime, so a retry with the same operation joins them.
import type { AgentLaunchResult } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { OrcaRuntimeService } from '../../../orca-runtime'

type ActiveAgentLaunch = {
  fingerprint: string
  promise: Promise<AgentLaunchResult>
  join: (signal?: AbortSignal) => Promise<AgentLaunchResult>
}

const activeAgentLaunchesByRuntime = new WeakMap<
  OrcaRuntimeService,
  Map<string, ActiveAgentLaunch>
>()

export function activeAgentLaunchesFor(
  runtime: OrcaRuntimeService
): Map<string, ActiveAgentLaunch> {
  let active = activeAgentLaunchesByRuntime.get(runtime)
  if (!active) {
    active = new Map()
    activeAgentLaunchesByRuntime.set(runtime, active)
  }
  return active
}

/** Cancel memory admission only when the last caller leaves a replay-safe launch. */
export function trackAgentLaunchCallers(
  fingerprint: string,
  execute: (signal: AbortSignal) => Promise<AgentLaunchResult>
): ActiveAgentLaunch {
  const controller = new AbortController()
  let callers = 0
  const promise = Promise.resolve().then(() => execute(controller.signal))
  return {
    fingerprint,
    promise,
    join(signal) {
      if (signal?.aborted) {
        if (callers === 0) {
          controller.abort(signal.reason)
        }
        return promise
      }
      callers += 1
      const leave = () => {
        callers -= 1
        if (callers === 0) {
          controller.abort(signal?.reason)
        }
      }
      signal?.addEventListener('abort', leave, { once: true })
      return promise.finally(() => signal?.removeEventListener('abort', leave))
    }
  }
}
