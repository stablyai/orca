import { readFile, readlink } from 'node:fs/promises'
import type { AgentProcessIdentity } from '../../agent-status/process/agent-process-presence'
import { BoundedMap } from '../../collections/bounded-map'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '../../concurrency/deadline-settle-notifier'
import type { ParsedHookEnvelope } from '../hook-envelope'
import { readHookTerminal, type HookPaneProcessIo } from './hook-process-root-evidence'
import type { ProcessReadGate } from './tmux-host-attachment-probe'
import { isHookRootTurn } from './hook-root-attempts'

export type LinuxHookPidResolver = (
  envelope: ParsedHookEnvelope,
  sender: AgentProcessIdentity,
  answerBy: number
) => Promise<number | undefined> | undefined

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
  const cache = new BoundedMap<string, Promise<number | undefined> | number | null>({
    maxEntries: 256
  })
  return (envelope, sender, answerBy) => {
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
      let entry = cache.get(key)
      if (typeof entry === 'number') {
        return entry
      }
      // A first hook may beat PTY registration. Retry on a new turn, never on every tool call.
      if (entry === null && !isHookRootTurn(envelope.eventName)) {
        return undefined
      }
      if (!entry) {
        if (monotonicNow() >= answerBy) {
          return undefined
        }
        const { io, gate } = createIo(AbortSignal.timeout(1000))
        const pending = findLinuxSender(io, gate, envelope, sender, namespace).catch(
          () => undefined
        )
        cache.set(key, pending)
        void pending.then((pid) => {
          if (cache.peek(key) === pending) {
            cache.set(key, pid ?? null)
          }
        })
        entry = pending
      }
      const result = await beforeDeadline(entry, answerBy)
      return result === DEADLINE_PASSED ? undefined : result
    })
  }
}
