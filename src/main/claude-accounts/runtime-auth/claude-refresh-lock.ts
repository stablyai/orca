import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
import { isOrcaClaudeChat } from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import type { ProviderChild } from '../../provider-process/provider-child'
import type { ProviderSpawnSpec } from '../../provider-process/provider-process-supervisor'

export const CLAUDE_REFRESH_WAIT_MS = 1_000

export function bindClaudeRefreshWait(child: ProviderChild, spec: ProviderSpawnSpec): void {
  const oneShot = spec.lifetime === 'one-shot' && basename(spec.command) === 'claude'
  if (!spec.supervised || !(isOrcaClaudeChat(spec.env) || oneShot)) {
    return
  }
  const config =
    spec.env.CLAUDE_CONFIG_DIR || resolve(spec.cwd, spec.env.HOME || homedir(), '.claude')
  const lock = resolve(spec.cwd, config, '.oauth_refresh.lock')
  let pending: Promise<void> | undefined
  child.waitForClaudeRefresh = () => {
    const started = child.pid && (!('writerPid' in child) || child.writerPid)
    const exited = child.leaderExited || child.exitCode !== null || child.signalCode !== null
    if (!started || exited || child.numericIdentityRetired) {
      return undefined
    }
    return (pending ??= waitForRelease(child, lock))
  }
}

type Stops = Set<() => void>
type Group = { stops: Stops; checked?: Stops; deadline: number }
const waiting = new Map<string, Group>()
let passDeadline = 0
let expiry: NodeJS.Timeout | undefined
let timer: NodeJS.Timeout | undefined

function waitForRelease(child: ProviderChild, lock: string): Promise<void> {
  // A timed-out lookup still occupies a filesystem worker until it returns.
  if (passDeadline && performance.now() >= passDeadline) {
    return Promise.resolve()
  }
  return new Promise((done) => {
    const group: Group = waiting.get(lock) ?? {
      stops: new Set(),
      deadline: Math.floor(performance.now()) + CLAUDE_REFRESH_WAIT_MS
    }
    const { stops } = group
    if (!stops.size) {
      if (passDeadline && !waiting.size) {
        timer = setTimeout(expire, Math.ceil(passDeadline - performance.now()), Infinity)
      }
      waiting.set(lock, group)
      expiry ??= setTimeout(expire, CLAUDE_REFRESH_WAIT_MS)
    }
    function finish(): void {
      child.off('exit', finish)
      group.checked?.delete(finish)
      stops.delete(finish)
      if (!stops.size) {
        waiting.delete(lock)
      }
      if (!waiting.size) {
        clearTimeout(expiry)
        expiry = undefined
        clearTimeout(timer)
      }
      done()
    }
    child.once('exit', finish)
    stops.add(finish)
    if (!passDeadline && stops.size === 1) {
      void poll()
    }
  })
}

function expire(now = Math.floor(performance.now())): void {
  for (const { stops, deadline } of waiting.values()) {
    const remaining = deadline - now
    if (remaining > 0) {
      expiry = setTimeout(expire, remaining)
      return
    }
    stops.forEach((finish) => finish())
  }
}

async function poll(): Promise<void> {
  clearTimeout(timer)
  passDeadline = performance.now() + 250
  timer = setTimeout(expire, 250, Infinity)
  // Collect simultaneous stops before taking the first folder's snapshot.
  await Promise.resolve()
  const free: Stops[] = []
  for (const [lock, group] of waiting) {
    group.checked = new Set(group.stops)
    const stat = await lstat(lock).catch(() => undefined)
    const held = stat && (stat.isDirectory() || stat.isFile()) && Date.now() - stat.mtimeMs < 60_000
    if (!held) {
      free.push(group.checked)
    }
  }
  clearTimeout(timer)
  passDeadline = 0
  free.forEach((stops) => stops.forEach((finish) => finish()))
  let again = false
  for (const group of waiting.values()) {
    again ||= group.checked?.size !== group.stops.size
    group.checked = undefined
  }
  if (again) {
    void poll()
  } else if (waiting.size) {
    timer = setTimeout(() => void poll(), 100)
  }
}
