import { readFile, readlink } from 'node:fs/promises'
import {
  bindLinuxHookProcess,
  matchesLinuxHookAlias,
  type AgentProcessIdentity
} from '../../agent-status/process/agent-process-presence'
import { BoundedMap } from '../../collections/bounded-map'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '../../concurrency/deadline-settle-notifier'
import type { ParsedHookEnvelope } from '../hook-envelope'
import { readHookTerminal, type HookPaneProcessIo } from './hook-process-root-evidence'
import type { ProcessReadGate } from './tmux-host-attachment-probe'
import {
  isHookRootTurn,
  MAX_HOOK_ROOT_ATTEMPTS,
  MAX_PENDING_HOOK_ROOT_ATTEMPTS
} from './hook-root-attempts'

export type LinuxHookPidResolver = (
  envelope: ParsedHookEnvelope,
  sender: AgentProcessIdentity,
  answerBy: number,
  owner?: AgentProcessIdentity
) => Promise<AgentProcessIdentity | undefined> | undefined

function pidNamespace(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return undefined
    }
  }
  if (!raw || typeof raw !== 'object' || !('pidNamespace' in raw)) {
    return undefined
  }
  return typeof raw.pidNamespace === 'string' && /^pid:\[\d{1,10}\]$/.test(raw.pidNamespace)
    ? raw.pidNamespace
    : undefined
}

// Only the pane's own terminal can supply a candidate. Sibling processes may share a start tick.
async function findLinuxSender(
  io: HookPaneProcessIo,
  gate: ProcessReadGate,
  envelope: ParsedHookEnvelope,
  sender: AgentProcessIdentity,
  namespace: string
): Promise<number | undefined> {
  const root = await io.resolveRoot(envelope.paneKey, envelope.worktreeId)
  if (!root || root === 'legacy') {
    return undefined
  }
  const terminal = await readHookTerminal(io, root.pid)
  if (!terminal) {
    return undefined
  }
  for (const { pid, startTime } of terminal.values()) {
    if (startTime !== sender.startTime) {
      continue
    }
    const ns = await gate(() => readlink(`/proc/${pid}/ns/pid`)).catch(() => null)
    if (ns === namespace) {
      const status = await gate(() => readFile(`/proc/${pid}/status`, 'utf8')).catch(() => '')
      const inner = /^NSpid:.*$/m.exec(status)?.[0].trim().split(/\s+/).at(-1)
      if (inner === String(sender.pid)) {
        return pid
      }
    }
  }
  return undefined
}

export function createLinuxHookPidResolver(
  createIo: (signal: AbortSignal) => { io: HookPaneProcessIo; gate: ProcessReadGate }
): LinuxHookPidResolver {
  let local: string | undefined
  const ready = readlink('/proc/self/ns/pid').then(
    (ns) => {
      local = ns
    },
    () => undefined
  )
  const cache = new BoundedMap<string, AgentProcessIdentity | null>({
    maxEntries: MAX_HOOK_ROOT_ATTEMPTS
  })
  const pending = new Map<string, Promise<AgentProcessIdentity | undefined>>()
  return (envelope, sender, answerBy, owner) => {
    const namespace = pidNamespace(envelope.record.agentProcess)
    if (!namespace || namespace === local) {
      return undefined
    }
    return ready.then(async () => {
      if (!local || namespace === local) {
        return undefined
      }
      const key = JSON.stringify([
        envelope.paneKey,
        envelope.worktreeId,
        namespace,
        sender.pid,
        sender.startTime
      ])
      if (owner && matchesLinuxHookAlias(owner, key)) {
        return owner
      }
      const cached = cache.get(key)
      if (cached) {
        return cached
      }
      let lookup = pending.get(key)
      if (!lookup) {
        // A first hook can beat PTY registration. Retry a miss on a new turn, not on every tool.
        if (cached === null && !isHookRootTurn(envelope.eventName)) {
          return undefined
        }
        if (pending.size >= MAX_PENDING_HOOK_ROOT_ATTEMPTS || monotonicNow() >= answerBy) {
          return undefined
        }
        const signal = AbortSignal.timeout(1000)
        const { io, gate } = createIo(signal)
        cache.delete(key)
        lookup = findLinuxSender(io, gate, envelope, sender, namespace)
          .then((pid) => {
            const process = pid === undefined ? undefined : bindLinuxHookProcess(sender, pid, key)
            if (process || !signal.aborted) {
              cache.set(key, process ?? null)
            }
            return process
          })
          .catch(() => undefined)
          .finally(() => pending.delete(key))
        pending.set(key, lookup)
      }
      const result = await beforeDeadline(lookup, answerBy)
      return result === DEADLINE_PASSED ? undefined : result
    })
  }
}
