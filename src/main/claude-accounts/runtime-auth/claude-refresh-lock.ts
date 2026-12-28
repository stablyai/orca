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
const waiting = new Map<string, Set<Stop>>()
let polling = false

function waitForRelease(
  child: ProviderChild,
  spec: ProviderSpawnSpec,
  startingUntil: number,
  interrupt?: () => void
): Promise<void> {
  const { env, cwd } = spec
  const { configDir, home } = auth.claudeLoginPaths(env, cwd)
  const lock = resolve(configDir ?? resolve(home, '.claude'), '.oauth_refresh.lock')
  return new Promise((done) => {
    let stops: Set<Stop> | undefined
    const began = performance.now()
    const login = () =>
      withTimeout(auth.checkClaudeLogin(env, undefined, undefined, cwd), 1000, { due: false })
    let record: (() => void) | undefined
    let closed = false
    const deadline = setTimeout(finish, interrupt ? RELAY_WAIT_MS : CLAUDE_REFRESH_WAIT_MS)
    function finish(): void {
      clearTimeout(deadline)
      child.off('exit', finish)
      if (stops?.delete(check) && !stops.size) {
        waiting.delete(lock)
      }
      record?.()
      closed = true
      done()
    }
    function observeSave(moment: LoginSaveResult['moment']): void {
      const before = login()
      record = () => {
        const ms = performance.now() - began
        const exited = child.leaderExited || child.exitCode !== null || child.signalCode !== null
        void Promise.all([before, login()]).then(([old, current]) => {
          let outcome: LoginSaveResult['outcome'] = exited ? 'exited' : 'unverified'
          if (ms >= RELAY_WAIT_MS) {
            outcome = 'limit'
          } else if (!exited && old.expiresAt !== undefined && current.expiresAt !== undefined) {
            outcome = current.expiresAt > old.expiresAt ? 'saved' : 'gave_up'
          }
          const wait = ms < 1000 ? '<1s' : ms < 10000 ? '1-10s' : ms < 30000 ? '10-30s' : '30s+'
          if (loginSaveResults.length < 64) {
            loginSaveResults.push({ outcome, wait, moment })
          }
        })
      }
    }
    const check: Stop = (owner) => {
      if (owner === 'free' && performance.now() >= startingUntil) {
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
        observeSave(startingUntil ? 'starting' : 'renewing')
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
      stops = waiting.get(lock) ?? new Set<Stop>()
      waiting.set(lock, stops)
      stops.add(check)
      if (!polling) {
        void poll()
      }
    }
    if (
      !child.stdout.readableDidRead &&
      performance.now() < startingUntil &&
      spec.lifetime !== 'one-shot' &&
      auth.claudeRenewsStoredLogin(env)
    ) {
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
  if (stat === undefined) {
    return 'unknown'
  }
  if (!stat || Date.now() - stat.mtimeMs >= 60_000) {
    return 'free'
  }
  const { handle } = await files.openLocalRegularFile(`${lock}.owner`)
  try {
    const note = JSON.parse((await files.readLocalFileBounded(handle, 1024)).toString())
    return typeof note.pid === 'number' ? note : 'unknown'
  } finally {
    await handle.close()
  }
}

async function poll(): Promise<void> {
  polling = true
  // Share one lookup per folder. A hung filesystem occupies only one worker. Each child times out independently.
  await Promise.resolve()
  for (const [lock, stops] of waiting) {
    const snapshot = [...stops]
    const owner = await lockOwner(lock).catch(() => 'unknown' as const)
    for (const check of snapshot) {
      if (stops.has(check)) {
        check(owner)
      }
    }
  }
  if (waiting.size) {
    setTimeout(() => void poll(), 100)
  } else {
    polling = false
  }
}
