import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { loginSaveResults, type LoginSaveResult } from '../../telemetry/claude-login-save'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import fs from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { isOrcaClaudeChat } from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import * as files from '../../filesystem/local-file-io/local-regular-file-read'
import type { ProviderChild } from '../../provider-process/provider-child'
import type { ProviderSpawnSpec } from '../../provider-process/provider-process-supervisor'
import * as auth from './claude-login-renewal-due'

export const CLAUDE_REFRESH_WAIT_MS = 1_000
const RELAY_WAIT_MS = 40_000
const STARTING_MS = 10_000

export function bindClaudeRefreshWait(child: ProviderChild, spec: ProviderSpawnSpec): void {
  const oneShot = spec.lifetime === 'one-shot' && basename(spec.command) === 'claude'
  if (!(isOrcaClaudeChat(spec.env) || (spec.supervised && oneShot))) {
    return
  }
  const startingUntil = performance.now() + STARTING_MS
  let pending: Promise<void> | undefined
  child.waitForClaudeRefresh = (interrupt) => {
    const started = child.pid && (interrupt || !('writerPid' in child) || child.writerPid)
    const exited = child.leaderExited || child.exitCode !== null || child.signalCode !== null
    if (pending || !started || exited || child.numericIdentityRetired) {
      return pending
    }
    return (pending = waitForRelease(child, spec, startingUntil, interrupt))
  }
}

type Owner = { pid: number; parentPid?: number }
type Stop = (owner: Owner | 'unknown' | 'free') => void
const waiting = new Map<string, Map<symbol, Stop>>()
const reads = new PrioritySemaphore(2)

function waitForRelease(
  child: ProviderChild,
  spec: ProviderSpawnSpec,
  startingUntil: number,
  interrupt?: () => void
): Promise<void> {
  const { env, cwd, lifetime } = spec
  const { configDir, home } = auth.claudeLoginPaths(env, cwd)
  const lock = resolve(configDir ?? resolve(home, '.claude'), '.oauth_refresh.lock')
  return new Promise((done) => {
    const id = Symbol()
    let stops: Map<symbol, Stop> | undefined
    const began = performance.now()
    const login = (fresh = false) => {
      const check = auth.checkClaudeLogin(env, undefined, undefined, cwd, fresh)
      return withTimeout(check, 1000, { due: false })
    }
    const starting = () => !child.stdout.readableDidRead && performance.now() < startingUntil
    let before: ReturnType<typeof login> | undefined
    let moment: LoginSaveResult['moment'] = 'renewing'
    let closed = false
    let initial: NodeJS.Timeout | undefined
    const deadline = setTimeout(finish, interrupt ? RELAY_WAIT_MS : CLAUDE_REFRESH_WAIT_MS)
    function finish(): void {
      clearTimeout(deadline)
      child.off('exit', finish)
      clearTimeout(initial)
      stops?.delete(id)
      closed = true
      done()
      if (before) {
        const ms = performance.now() - began
        const exited = child.leaderExited || child.exitCode !== null || child.signalCode !== null
        void Promise.all([before, login(true)]).then(([old, current]) => {
          let outcome: LoginSaveResult['outcome'] = exited ? 'exited' : 'unverified'
          if (ms >= RELAY_WAIT_MS) {
            outcome = 'limit'
          } else if (old.expiresAt && current.expiresAt) {
            outcome = current.expiresAt > old.expiresAt ? 'saved' : exited ? 'exited' : 'gave_up'
          }
          const wait = ms < 1000 ? '<1s' : ms < 10000 ? '1-10s' : ms < 30000 ? '10-30s' : '30s+'
          if (loginSaveResults.length < 64) {
            loginSaveResults.push({ outcome, wait, moment })
          }
        })
      }
    }
    const check: Stop = (owner) => {
      clearTimeout(initial)
      if (owner === 'free' && !starting()) {
        return finish()
      }
      if (typeof owner === 'object') {
        const owns = (pid?: number) => pid && (pid === owner.pid || pid === owner.parentPid)
        if (!owns(child.pid) && !owns(child.writerPid)) {
          return finish()
        }
        startingUntil = 0
      }
      if (interrupt) {
        moment = startingUntil ? 'starting' : 'renewing'
        before = login()
        interrupt()
        interrupt = undefined
      }
    }
    child.once('exit', finish)
    function start(due: boolean): void {
      if (closed) {
        return
      }
      startingUntil = due ? startingUntil : 0
      initial = due ? undefined : setTimeout(finish, CLAUDE_REFRESH_WAIT_MS)
      stops = waiting.get(lock) ?? new Map()
      if (!waiting.has(lock)) {
        waiting.set(lock, stops)
        void poll(lock, stops)
      }
      stops.set(id, check)
    }
    if (starting() && lifetime !== 'one-shot' && auth.claudeRenewsStoredLogin(env)) {
      void login().then(({ due, expiresAt }) =>
        start(due && (!expiresAt || expiresAt <= Date.now() + 300_000))
      )
    } else {
      start(false)
    }
  })
}

async function lockOwner(lock: string): Promise<Owner | 'unknown' | 'free'> {
  const stat = await fs
    .lstat(lock)
    .catch((error: unknown) => (isDefinitiveAbsence(error) ? null : undefined))
  if (!stat || Date.now() - stat.mtimeMs >= 60_000) {
    return stat === undefined ? 'unknown' : 'free'
  }
  const { handle } = await files.openLocalRegularFile(`${lock}.owner`)
  try {
    const note = JSON.parse((await files.readLocalFileBounded(handle, 1024)).toString())
    return typeof note.pid === 'number' ? note : 'unknown'
  } finally {
    await handle.close()
  }
}

async function poll(lock: string, stops: Map<symbol, Stop>): Promise<void> {
  // Leave workers available to the rest of the daemon even if two mounts stop responding.
  const release = await reads.acquire(0)
  const snapshot = [...stops.keys()]
  const owner = snapshot.length ? await lockOwner(lock).catch(() => 'unknown' as const) : 'free'
  release()
  for (const id of snapshot) {
    stops.get(id)?.(owner)
  }
  if (stops.size) {
    setTimeout(() => void poll(lock, stops), 100)
  } else {
    waiting.delete(lock)
  }
}
