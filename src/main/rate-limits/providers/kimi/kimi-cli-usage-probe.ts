import { spawn as nodeSpawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../../shared/shell/wsl/wsl-login-shell-command'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import type { KimiHomeResolution } from '../../../kimi/kimi-runtime-home'

const KIMI_WEB_ARGS = ['web', '--json', '--port', '0']
const BOOT_TIMEOUT_MS = 10_000
const USAGE_TIMEOUT_MS = 10_000
const SIGKILL_AFTER_MS = 2_000
const MAX_BOOT_OUTPUT_LENGTH = 100_000

export type KimiCliProbeResult =
  | { ok: true }
  | { ok: false; reason: 'binary-missing' | 'failed' | 'aborted' }

type ProbeChild = {
  stdout: {
    on(event: 'data', listener: (chunk: Buffer | string) => void): unknown
    off(event: 'data', listener: (chunk: Buffer | string) => void): unknown
  } | null
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill(signal?: NodeJS.Signals): boolean
  on(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'close' | 'exit', listener: () => void): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'close' | 'exit', listener: () => void): unknown
}

export type KimiCliProbeDeps = {
  spawn?: (command: string, args: string[], cwd: string | undefined) => ProbeChild
  fetch?: typeof fetch
  bootTimeoutMs?: number
  sigkillAfterMs?: number
}

type KimiWebBoot = { origin: string; token: string }

class KimiBinaryMissingError extends Error {}

const inFlightByHome = new Map<string, Promise<KimiCliProbeResult>>()

function defaultSpawn(command: string, args: string[], cwd: string | undefined): ProbeChild {
  return nodeSpawn(command, args, {
    cwd,
    env: { ...process.env, KIMI_CODE_NO_AUTO_UPDATE: '1' },
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true
  })
}

function buildLaunch(home: KimiHomeResolution): {
  command: string
  args: string[]
  cwd: string | undefined
} {
  const wsl = home.path ? parseWslUncPath(home.path) : null
  if (process.platform === 'win32' && wsl) {
    const script = buildWslLoginShellCommand(
      `exec kimi ${KIMI_WEB_ARGS.map(quotePosixShell).join(' ')}`
    )
    return {
      command: windowsSystem32Binary('wsl.exe'),
      args: buildWslExecArgs(wsl.distro, ['sh', '-c', script]),
      cwd: resolveWslInteropSpawnCwd()
    }
  }
  return { command: 'kimi', args: KIMI_WEB_ARGS, cwd: tmpdir() }
}

function parseBootLine(line: string): KimiWebBoot | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) {
    return null
  }
  try {
    const value: unknown = JSON.parse(trimmed)
    if (typeof value !== 'object' || value === null) {
      return null
    }
    const { origin, token } = value as { origin?: unknown; token?: unknown }
    if (typeof origin !== 'string' || typeof token !== 'string' || !token) {
      return null
    }
    // The server is ours and loopback-only; never send the bearer anywhere else.
    const url = new URL(origin)
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      ? { origin: url.origin, token }
      : null
  } catch {
    return null
  }
}

function readBootLine(child: ProbeChild, timeoutMs: number): Promise<KimiWebBoot> {
  return new Promise((resolve, reject) => {
    const stdout = child.stdout
    if (!stdout) {
      reject(new Error('kimi web exposed no stdout'))
      return
    }
    let buffer = ''
    const timer = setTimeout(() => finish(new Error('kimi web boot timed out')), timeoutMs)
    function finish(error: Error | null, boot?: KimiWebBoot): void {
      clearTimeout(timer)
      stdout!.off('data', onData)
      child.off('error', onError)
      child.off('close', onClose)
      if (boot) {
        resolve(boot)
      } else {
        reject(error)
      }
    }
    function onData(chunk: Buffer | string): void {
      buffer += chunk.toString()
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const boot = parseBootLine(buffer.slice(0, newline))
        if (boot) {
          finish(null, boot)
          return
        }
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
      }
      if (buffer.length > MAX_BOOT_OUTPUT_LENGTH) {
        finish(new Error('kimi web boot output too long'))
      }
    }
    function onError(error: Error): void {
      finish(
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? new KimiBinaryMissingError('kimi binary not found')
          : error
      )
    }
    function onClose(): void {
      finish(new Error('kimi web exited before boot'))
    }
    stdout.on('data', onData)
    child.once('error', onError)
    child.once('close', onClose)
  })
}

function hasExited(child: ProbeChild): boolean {
  return child.exitCode != null || child.signalCode != null
}

async function terminate(child: ProbeChild, sigkillAfterMs: number): Promise<void> {
  if (hasExited(child)) {
    return
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // Already gone.
      }
      done()
    }, sigkillAfterMs)
    function done(): void {
      clearTimeout(timer)
      child.off('exit', done)
      child.off('close', done)
      resolve()
    }
    child.once('exit', done)
    child.once('close', done)
    try {
      child.kill('SIGTERM')
    } catch {
      done()
    }
  })
}

async function runProbe(
  home: KimiHomeResolution,
  deps: KimiCliProbeDeps
): Promise<KimiCliProbeResult> {
  const launch = buildLaunch(home)
  let child: ProbeChild | null = null
  try {
    child = (deps.spawn ?? defaultSpawn)(launch.command, launch.args, launch.cwd)
    // Late errors (e.g. a failed kill) must never become uncaught exceptions.
    child.on('error', () => {})
    // Spawn failures arrive as 'error' events, which readBootLine maps to binary-missing.
    const boot = await readBootLine(child, deps.bootTimeoutMs ?? BOOT_TIMEOUT_MS)
    // Kimi's own OAuthManager refreshes under its lockfile; the bearer is an ephemeral in-memory token.
    const res = await (deps.fetch ?? fetch)(`${boot.origin}/api/v1/oauth/usage`, {
      headers: { Authorization: `Bearer ${boot.token}`, Accept: 'application/json' },
      signal: abortSignalWithTimeout(undefined, USAGE_TIMEOUT_MS)
    })
    await res.body?.cancel().catch(() => {})
    return res.ok ? { ok: true } : { ok: false, reason: 'failed' }
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof KimiBinaryMissingError ? 'binary-missing' : 'failed'
    }
  } finally {
    if (child) {
      await terminate(child, deps.sigkillAfterMs ?? SIGKILL_AFTER_MS)
    }
  }
}

/** Ask the Kimi CLI to refresh its own OAuth credentials with zero LLM tokens; concurrent callers per home share one probe. */
export function refreshKimiOAuthViaCli(
  home: KimiHomeResolution,
  options?: { signal?: AbortSignal; deps?: KimiCliProbeDeps }
): Promise<KimiCliProbeResult> {
  const key = `${home.runtime}:${home.wslDistro ?? ''}:${home.path ?? ''}`
  let probe = inFlightByHome.get(key)
  if (!probe) {
    const started = runProbe(home, options?.deps ?? {})
    probe = started
    inFlightByHome.set(key, started)
    const clear = (): void => {
      if (inFlightByHome.get(key) === started) {
        inFlightByHome.delete(key)
      }
    }
    void started.then(clear, clear)
  }
  // The probe is shared, so one caller's abort only detaches that caller.
  return waitForPromiseWithSignal(probe, options?.signal).catch(() => ({
    ok: false as const,
    reason: 'aborted' as const
  }))
}
