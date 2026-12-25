// Only for the store and delivery regressions. Process evidence is covered separately.
import { randomUUID } from 'node:crypto'
import { observeWorkspaceExit, verifyProcessTreeExited } from './workspace-stop-proof'
import type { StructuredAgentSessionProviderChild } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'

function findDeadSyntheticPid(): number {
  for (let pid = 99_998; pid >= 80_000; pid--) {
    if (verifyProcessTreeExited({ pgid: pid, pids: [pid] })) {
      return pid
    }
  }
  return 99_998
}

export function simulatedExits() {
  const deadPid = findDeadSyntheticPid()
  const closed = new WeakSet<StructuredAgentSessionProviderChild>()
  const children = new Map<string, StructuredAgentSessionProviderChild>()
  function child(id: string) {
    const existing = children.get(id)
    if (existing) {
      return existing
    }
    const c: StructuredAgentSessionProviderChild = {
      generation: randomUUID(),
      phase: 'ready',
      fence: 1,
      exitObservation: () =>
        closed.has(c)
          ? {
              close: {
                processExit: { root: 'exited', workload: 'exited' },
                inheritedPipeOnly: false,
                pgid: deadPid,
                descendantPids: [deadPid]
              }
            }
          : {}
    }
    children.set(id, c)
    return c
  }
  return {
    child,
    serialize: async (_id: string, fn: () => Promise<void>) => fn(),
    observe(id: string, op: string) {
      const c = child(id)
      closed.add(c)
      observeWorkspaceExit(c, id, op)
      children.delete(id)
    }
  }
}
