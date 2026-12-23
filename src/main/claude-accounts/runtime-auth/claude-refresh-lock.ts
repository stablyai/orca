import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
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

function waitForRelease(child: ProviderChild, lock: string): Promise<void> {
  return new Promise((done) => {
    const start = performance.now()
    let finished = false
    let retry: NodeJS.Timeout | undefined
    let timeout = setTimeout(finish, 250)
    function finish(): void {
      finished = true
      clearTimeout(timeout)
      clearTimeout(retry)
      child.off('exit', finish)
      done()
    }
    async function check(): Promise<void> {
      const stat = await lstat(lock).catch(() => undefined)
      if (finished) {
        return
      }
      const elapsed = performance.now() - start
      if (
        !stat ||
        !(stat.isDirectory() || stat.isFile()) ||
        Date.now() - stat.mtimeMs >= 60_000 ||
        elapsed >= (retry ? CLAUDE_REFRESH_WAIT_MS : 250)
      ) {
        finish()
        return
      }
      if (!retry) {
        clearTimeout(timeout)
        timeout = setTimeout(finish, CLAUDE_REFRESH_WAIT_MS - elapsed)
      }
      retry = setTimeout(() => void check(), 100)
    }
    child.once('exit', finish)
    void check()
  })
}
