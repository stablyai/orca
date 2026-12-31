import { setTimeout as delay } from 'node:timers/promises'
import {
  captureDescendantSnapshot,
  hasUnambiguousStartIdentity,
  type DescendantSnapshot
} from '../../pty/process-retirement/pty-descendant-termination'
import { excludeCodexManagedDaemons } from '../../pty/process-retirement/pty-shell-job-preservation'
import type { CodexExitWait } from '../protocol/daemon-rpc-contract'
import type { Session } from '../sessions/session'

export async function waitForCodexExit(
  session: Session,
  wait: CodexExitWait,
  signal: AbortSignal
): Promise<DescendantSnapshot | undefined> {
  const start = performance.now()
  const budget = Math.min(3000, wait.deadline - Date.now())
  if (
    !Number.isFinite(budget) ||
    budget <= 0 ||
    session.launchAgent !== 'codex' ||
    process.platform !== 'darwin' ||
    session.incarnationId !== wait.incarnation
  ) {
    return
  }
  const remaining = () => Math.ceil(start + budget - performance.now())
  const timer = new AbortController()
  const clock = setTimeout(() => timer.abort(), budget)
  const stop = AbortSignal.any([timer.signal, signal])
  const expired = new Promise<undefined>((resolve) => {
    if (stop.aborted) {
      resolve(undefined)
    } else {
      stop.addEventListener('abort', () => resolve(undefined), { once: true })
    }
  })
  let outcome = 'unverified'
  let retained: DescendantSnapshot | undefined
  try {
    const initial = await Promise.race([
      captureDescendantSnapshot(session.pid, { timeoutMs: Math.min(250, budget) }),
      expired
    ])
    const agent = initial?.descendants.find((row) => row.pid === wait.pid)
    if (
      !session.isAlive ||
      !initial?.root ||
      !agent ||
      agent.zombie ||
      Date.parse(agent.startedAt) !== Date.parse(`${wait.startTime} UTC`)
    ) {
      return
    }
    const owned = await Promise.race([excludeCodexManagedDaemons(initial), expired])
    if (!owned) {
      return
    }
    retained = {
      ...owned,
      descendants: owned.descendants.filter((row) =>
        hasUnambiguousStartIdentity(row, initial.capturedAtMs)
      ),
      reDerivedPids: new Set()
    }
    while (!stop.aborted && session.isAlive && remaining() > 0) {
      await delay(Math.min(100, remaining()), undefined, { signal: stop })
      if (remaining() <= 0) {
        break
      }
      const current = await Promise.race([
        captureDescendantSnapshot(session.pid, { timeoutMs: Math.min(150, remaining()) }),
        expired
      ])
      if (!current?.root || current.root.startedAt !== initial.root.startedAt) {
        return retained
      }
      if (
        !current.descendants.some(
          (row) =>
            row.pid === agent.pid &&
            row.startedAt === agent.startedAt &&
            row.pgid === agent.pgid &&
            !row.zombie
        )
      ) {
        outcome = 'agent-gone'
        return retained
      }
    }
    outcome = signal.aborted ? 'forced' : session.isAlive ? 'timeout' : 'terminal-exited'
  } catch {
    outcome = signal.aborted ? 'forced' : 'failed'
  } finally {
    clearTimeout(clock)
    if (signal.aborted) {
      outcome = 'forced'
    } else if (timer.signal.aborted || remaining() <= 0) {
      outcome = 'timeout'
    }
    timer.abort()
    console.info('[pty] Codex SessionEnd', {
      outcome,
      elapsedMs: Math.round(performance.now() - start),
      pluginResult: 'unknown'
    })
  }
  return retained
}
