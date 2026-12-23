import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { isOrcaClaudeChat } from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import type { ProviderChild } from '../../provider-process/provider-child'
import type { ProviderSpawnSpec } from '../../provider-process/provider-process-supervisor'

export const CLAUDE_REFRESH_WAIT_MS = 1_000

export function bindClaudeRefreshWait(child: ProviderChild, spec: ProviderSpawnSpec): void {
  if (
    !spec.supervised ||
    !(
      isOrcaClaudeChat(spec.env) ||
      (spec.lifetime === 'one-shot' && basename(spec.command) === 'claude')
    )
  ) {
    return
  }
  const config =
    spec.env.CLAUDE_CONFIG_DIR || resolve(spec.cwd, spec.env.HOME || homedir(), '.claude')
  const lock = resolve(spec.cwd, config, '.oauth_refresh.lock')
  let pending: Promise<void> | undefined
  child.waitForClaudeRefresh = () => {
    if (
      !child.pid ||
      ('writerPid' in child && !child.writerPid) ||
      child.leaderExited ||
      child.numericIdentityRetired ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      return undefined
    }
    return (pending ??= waitForRelease(child, lock))
  }
}

type RefreshCheck = { waiting: Set<() => void>; retry?: NodeJS.Timeout }

const checks = new Map<string, RefreshCheck | null>()
let batch: Promise<void> | undefined

function waitForRelease(child: ProviderChild, lock: string): Promise<void> {
  const active = checks.get(lock)
  if (active === null) {
    return Promise.resolve()
  }
  const check: RefreshCheck = active ?? { waiting: new Set() }
  return new Promise((done) => {
    const timeout = setTimeout(finish, CLAUDE_REFRESH_WAIT_MS)
    function finish(): void {
      clearTimeout(timeout)
      child.off('exit', finish)
      check.waiting.delete(finish)
      if (!check.waiting.size && check.retry) {
        clearTimeout(check.retry)
        checks.delete(lock)
      }
      done()
    }
    child.once('exit', finish)
    check.waiting.add(finish)
    if (!active || check.retry) {
      checks.set(lock, check)
      void poll(lock, check)
    }
  })
}

async function poll(lock: string, check: RefreshCheck): Promise<void> {
  clearTimeout(check.retry)
  check.retry = undefined
  // A timeout releases the children, but cannot cancel the filesystem operation.
  const deadline = performance.now() + 250
  const timeout = setTimeout(() => {
    checks.set(lock, null)
    check.waiting.forEach((finish) => finish())
  }, 250)
  const stat = await lstat(lock).catch(() => undefined)
  clearTimeout(timeout)
  const held = stat && (stat.isDirectory() || stat.isFile()) && Date.now() - stat.mtimeMs < 60_000
  if (check.waiting.size && held && performance.now() < deadline) {
    check.retry = setTimeout(() => void poll(lock, check), 100)
    return
  }
  checks.delete(lock)
  // Let folders that answered together request the same process snapshot.
  if (checks.size || batch) {
    await (batch ??= nextTurn().finally(() => {
      batch = undefined
    }))
  }
  check.waiting.forEach((finish) => finish())
}
