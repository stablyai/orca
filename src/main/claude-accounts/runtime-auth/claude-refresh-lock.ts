import { dedupeInFlightRun } from '#shared/concurrency/in-flight-run-dedupe'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { isHostShuttingDown, onHostShutdown } from '../../host/host-shutdown-state'
import {
  loginSaves,
  loginSaveResults,
  type LoginSaveResult
} from '../../telemetry/claude-login-save'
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
const CHAT_WAIT_MS = 40_000
const STARTING_MS = 10_000

export function bindClaudeRefreshWait(child: ProviderChild, spec: ProviderSpawnSpec): void {
  const oneShot = spec.lifetime === 'one-shot' && basename(spec.command) === 'claude'
  if (!(isOrcaClaudeChat(spec.env) || (spec.supervised && oneShot))) {
    return
  }
  let startingUntil = performance.now() + STARTING_MS
  void child.ready?.then(
    () => {
      startingUntil = performance.now() + STARTING_MS
    },
    () => {}
  )
  let pending: Promise<void> | undefined
  child.waitForClaudeRefresh = (interrupt, placement) => {
    if (placement === 'direct' && isHostShuttingDown()) {
      interrupt = undefined
    }
    const started = child.pid && (interrupt || !('writerPid' in child) || child.writerPid)
    const exited = child.leaderExited || child.exitCode !== null || child.signalCode !== null
    if (pending || !started || exited || child.numericIdentityRetired) {
      return pending
    }
    return (pending = waitForRelease(child, spec, startingUntil, interrupt, placement))
  }
}

type Owner = { pid: number; parentPid?: number }
type Stop = (owner: Owner | 'unknown' | 'free') => void
type Group = { stops: Map<symbol, Stop>; controller: AbortController; reading?: boolean }
const waiting = new Map<string, Group>()
const logins = new Map<string, Promise<auth.ClaudeLoginCheck>>()
const credentials = new PrioritySemaphore(2)
const reads = new PrioritySemaphore(2)

function waitForRelease(
  child: ProviderChild,
  spec: ProviderSpawnSpec,
  startingUntil: number,
  interrupt?: () => void,
  placement: 'direct' | 'relayed' = 'relayed'
): Promise<void> {
  const { env, cwd, lifetime } = spec
  const { configDir, home } = auth.claudeLoginPaths(env, cwd)
  const lock = resolve(configDir ?? resolve(home, '.claude'), '.oauth_refresh.lock')
  return new Promise((done) => {
    const id = Symbol()
    let group: Group | undefined
    let closed = false
    const began = performance.now()
    const login = (fresh = false) =>
      dedupeInFlightRun(logins, JSON.stringify([lock, env.CLAUDE_CONFIG_DIR, fresh]), () => {
        const controller = new AbortController()
        const admit = () => credentials.acquire(0, controller.signal)
        const read = auth.checkClaudeLogin(env, undefined, undefined, cwd, fresh, admit)
        return withTimeout(read, 1000, { due: false }).finally(() => controller.abort())
      })
    const starting = () => !child.stdout.readableDidRead && performance.now() < startingUntil
    let before: ReturnType<typeof login> | undefined
    let moment: LoginSaveResult['moment'] = 'renewing'
    const startup =
      starting() && lifetime !== 'one-shot' && auth.claudeRenewsStoredLogin(env) && login()
    let initial: NodeJS.Timeout | undefined
    const deadline = setTimeout(finish, interrupt ? CHAT_WAIT_MS : CLAUDE_REFRESH_WAIT_MS)
    // A close already waiting in the app must not hold up quit.
    const off = placement === 'direct' && interrupt ? onHostShutdown(finish) : undefined
    function finish(): void {
      off?.()
      clearTimeout(deadline)
      child.off('exit', finish)
      clearTimeout(initial)
      closed = true
      if (group?.stops.delete(id) && !group.stops.size && !group.reading) {
        group.controller.abort()
        waiting.delete(lock)
      }
      done()
      if (before && (placement === 'direct' || loginSaveResults.length < 64)) {
        const ms = performance.now() - began
        const exited = child.leaderExited || child.exitCode !== null || child.signalCode !== null
        void Promise.all([before, login(true)]).then(([old, current]) => {
          let outcome: LoginSaveResult['outcome'] = exited ? 'exited' : 'unverified'
          if (ms >= CHAT_WAIT_MS) {
            outcome = 'limit'
          } else if (old.expiresAt && current.expiresAt) {
            outcome = current.expiresAt > old.expiresAt ? 'saved' : exited ? 'exited' : 'gave_up'
          }
          const wait = ms < 1000 ? '<1s' : ms < 10000 ? '1-10s' : ms < 30000 ? '10-30s' : '30s+'
          if (placement === 'direct') {
            loginSaves.track?.({ outcome, wait, moment, placement })
          } else if (loginSaveResults.length < 64) {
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
        before = startup || login()
        interrupt()
        interrupt = undefined
      }
    }
    child.once('exit', finish)
    const ready = startup || Promise.resolve<auth.ClaudeLoginCheck>({ due: false })
    void ready.then(({ due, expiresAt }) => {
      if (closed) {
        return
      }
      if (!due || (expiresAt && expiresAt > Date.now() + 300_000)) {
        startingUntil = 0
        initial = setTimeout(finish, CLAUDE_REFRESH_WAIT_MS)
      }
      group = waiting.get(lock) ?? { stops: new Map(), controller: new AbortController() }
      group.stops.set(id, check)
      if (!waiting.has(lock)) {
        waiting.set(lock, group)
        void poll(lock, group)
      }
    })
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

async function poll(lock: string, group: Group): Promise<void> {
  const { stops, controller } = group
  // Leave workers available to the rest of the daemon even if two mounts stop responding.
  const release = await reads.acquire(0, controller.signal).catch(() => undefined)
  if (!release) {
    return
  }
  group.reading = true
  const snapshot = [...stops.keys()]
  const owner = snapshot.length ? await lockOwner(lock).catch(() => 'unknown' as const) : 'free'
  release()
  group.reading = false
  for (const id of snapshot) {
    stops.get(id)?.(owner)
  }
  if (stops.size) {
    setTimeout(() => void poll(lock, group), 100)
  } else if (waiting.get(lock) === group) {
    waiting.delete(lock)
  }
}
