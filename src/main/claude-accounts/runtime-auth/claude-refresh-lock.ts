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

const waiting = new Map<string, { stops: Set<() => void>; deadline: number }>()
let checking = false
let expiry: NodeJS.Timeout | undefined
let timer: NodeJS.Timeout | undefined

function waitForRelease(child: ProviderChild, lock: string): Promise<void> {
  // A timed-out lookup still occupies a filesystem worker until it returns.
  if (checking && !waiting.size) {
    return Promise.resolve()
  }
  return new Promise((done) => {
    const stops = waiting.get(lock)?.stops ?? new Set<() => void>()
    if (!stops.size) {
      waiting.set(lock, { stops, deadline: Math.floor(performance.now()) + CLAUDE_REFRESH_WAIT_MS })
      expiry ??= setTimeout(expire, CLAUDE_REFRESH_WAIT_MS)
    }
    function finish(): void {
      child.off('exit', finish)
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
    if (!checking && stops.size === 1) {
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
  checking = true
  timer = setTimeout(expire, 250, Infinity)
  const free: Set<() => void>[] = []
  for (const [lock, { stops }] of waiting) {
    const stat = await lstat(lock).catch(() => undefined)
    const held = stat && (stat.isDirectory() || stat.isFile()) && Date.now() - stat.mtimeMs < 60_000
    if (!held) {
      free.push(stops)
    }
  }
  clearTimeout(timer)
  checking = false
  free.forEach((stops) => stops.forEach((finish) => finish()))
  if (waiting.size) {
    timer = setTimeout(() => void poll(), 100)
  }
}
