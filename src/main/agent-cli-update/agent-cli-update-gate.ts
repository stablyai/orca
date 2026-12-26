// Checks of an agent's own CLI and updates of it never overlap on this host, except a Grok release
// lookup that outlives the 10 s its check waits.

import type {
  AgentCliUpdateAgent,
  AgentCliUpdateRunResult
} from '../../shared/agent-launch/installation/agent-cli-update'
import type { AgentCliCheck } from './agent-cli-channel-lag'

type Gate = {
  checks: Set<Promise<unknown>>
  probe?: Promise<unknown>
  update: Promise<unknown> | null
  lastRead: AgentCliCheck
}

// One per supported agent, kept for the process lifetime.
const gates = new Map<AgentCliUpdateAgent, Gate>()

function gateFor(agent: AgentCliUpdateAgent): Gate {
  let gate = gates.get(agent)
  if (!gate) {
    gate = { checks: new Set(), update: null, lastRead: null }
    gates.set(agent, gate)
  }
  return gate
}

export function openCode(agent: string) {
  return agent === 'opencode' || agent === 'opencode2'
}

/** Runs `check`; while an update of `agent` is running or waiting, its last finished check answers. */
export async function checkThroughGate(
  agent: AgentCliUpdateAgent,
  check: () => Promise<AgentCliCheck>
): Promise<AgentCliCheck> {
  const gate = gateFor(agent)
  if (gate.update) {
    return gate.lastRead
  }
  // Reuse the version cache once a scheduled probe settles, even if its lookup failed.
  const running = gate.probe ? gate.probe.then(check, check) : check()
  gate.checks.add(running)
  try {
    const read = await running
    gate.lastRead = read
    return read
  } finally {
    gate.checks.delete(running)
  }
}

/** A scheduled probe never substitutes the last manual answer or races a pending update. */
export async function readWhenIdle<T>(
  agent: AgentCliUpdateAgent,
  read: () => Promise<T>
): Promise<T | undefined> {
  const gate = gateFor(agent)
  if (gate.update || gate.checks.size) {
    return
  }
  const running = read()
  gate.probe = running
  gate.checks.add(running)
  try {
    return await running
  } finally {
    gate.probe = undefined
    gate.checks.delete(running)
  }
}

/** Runs `update` after the agent's running checks finish; no new one starts until it ends. */
export async function updateThroughGate(
  agent: AgentCliUpdateAgent,
  update: () => Promise<AgentCliUpdateRunResult>
): Promise<AgentCliUpdateRunResult> {
  const gate = gateFor(agent)
  const family = openCode(agent) ? [gateFor('opencode'), gateFor('opencode2')] : [gate]
  const waits = family.flatMap((g) => (g.update ? [...g.checks, g.update] : [...g.checks]))
  const running = Promise.allSettled(waits).then(update)
  for (const member of family) {
    member.update = running
  }
  try {
    const result = await running
    if (result.ok) {
      // The read from before it no longer describes the CLI.
      gate.lastRead = null
    }
    return result
  } finally {
    for (const member of family) {
      if (member.update === running) {
        member.update = null
        if (openCode(agent)) {
          member.lastRead = null
        }
      }
    }
  }
}

/** Waits for an in-flight update promise to settle, bounded by `deadlineMs`, request `signal`, and `cancelWait`. */
async function waitForUpdateRun(
  run: Promise<unknown>,
  deadlineMs: number,
  signal?: AbortSignal,
  cancelWait?: AbortSignal
): Promise<'settled' | 'timeout' | 'aborted' | 'cancelled'> {
  if (signal?.aborted) {
    return 'aborted'
  }
  if (cancelWait?.aborted) {
    return 'cancelled'
  }
  const remainingMs = deadlineMs - Date.now()
  if (remainingMs <= 0) {
    return 'timeout'
  }
  return new Promise<'settled' | 'timeout' | 'aborted' | 'cancelled'>((resolve) => {
    let done = false
    const finish = (outcome: 'settled' | 'timeout' | 'aborted' | 'cancelled') => {
      if (done) {
        return
      }
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      cancelWait?.removeEventListener('abort', onCancelWait)
      resolve(outcome)
    }
    const onAbort = () => finish('aborted')
    const onCancelWait = () => finish('cancelled')
    const timer = setTimeout(() => finish('timeout'), remainingMs)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
    cancelWait?.addEventListener('abort', onCancelWait, { once: true })
    void run.then(
      () => finish('settled'),
      () => finish('settled')
    )
  })
}

export type AgentCliUpdateCheckWaitOptions = {
  waitForRunningUpdatesMs?: number
  signal?: AbortSignal
  cancelWait?: AbortSignal
}

/** Reads each agent; when `waitForRunningUpdatesMs` is positive, waits up to one shared deadline for
 *  any active update first, then re-reads any agent whose update ended while other reads were out. */
export async function checkAgentsAfterActiveUpdates(
  agents: readonly AgentCliUpdateAgent[],
  runs: ReadonlyMap<AgentCliUpdateAgent, { result: Promise<unknown> }>,
  read: (agent: AgentCliUpdateAgent) => Promise<AgentCliCheck>,
  updated: Set<AgentCliUpdateAgent>,
  stop: () => boolean,
  options?: AgentCliUpdateCheckWaitOptions
): Promise<AgentCliCheck[]> {
  const waitMs = options?.waitForRunningUpdatesMs
  const signal = options?.signal
  const cancelWait = options?.cancelWait
  const deadlineMs = waitMs && waitMs > 0 ? Date.now() + waitMs : null
  const reads =
    deadlineMs === null || cancelWait?.aborted
      ? await Promise.all(agents.map(read))
      : await Promise.all(
          agents.map(async (agent) => {
            while (!signal?.aborted && !cancelWait?.aborted && !stop()) {
              const run = runs.get(agent)?.result
              if (
                !run ||
                (await waitForUpdateRun(run, deadlineMs, signal, cancelWait)) !== 'settled'
              ) {
                break
              }
            }
            if (signal?.aborted || stop()) {
              return null
            }
            updated.delete(agent)
            return read(agent)
          })
        )
  // An agent whose update ended while this was out is read again.
  while (updated.size > 0 && !stop()) {
    const again = [...updated]
    updated.clear()
    const fresh = await Promise.all(again.map(read))
    again.forEach((agent, index) => {
      reads[agents.indexOf(agent)] = fresh[index]
    })
  }
  return reads
}
