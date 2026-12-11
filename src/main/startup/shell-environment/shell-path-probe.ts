import type { ChildProcess } from 'node:child_process'
import { delimiter, win32 as pathWin32 } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type { ShellHydrationFailureReason } from '../../../shared/shell/launch/shell-path-hydration-types'
import { resolveWindowsShellStartupFamily } from '../../../shared/shell/launch/windows-terminal-shell'
import { stripAnsiEscapeSequences } from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { bindShellProbeLifetime } from './shell-probe-lifetime'

// Loaded profiles measured 6-7s, exceeding 5s. Ten seconds extends Windows terminal/Git gating only for already-slow profiles; POSIX startup remains fire-and-forget.
const SPAWN_TIMEOUT_MS = 10_000

// Share the telemetry failure taxonomy so resolve sites and schema cannot drift.
export type HydrationResult =
  | { ok: true; segments: string[]; failureReason: 'none' }
  | {
      ok: false
      segments: []
      failureReason: Exclude<ShellHydrationFailureReason, 'none'>
    }

export const SHELL_PATH_DELIMITER = '__ORCA_SHELL_PATH__'

export function parseCapturedPath(stdout: string, pathDelimiter: string): string[] {
  // Why: rc-file banners and colored prompts can leak escapes into the captured output.
  const cleaned = stripAnsiEscapeSequences(stdout)
  const first = cleaned.indexOf(SHELL_PATH_DELIMITER)
  if (first === -1) {
    return []
  }
  const second = cleaned.indexOf(SHELL_PATH_DELIMITER, first + SHELL_PATH_DELIMITER.length)
  if (second === -1) {
    return []
  }
  const value = cleaned.slice(first + SHELL_PATH_DELIMITER.length, second).trim()
  if (!value) {
    return []
  }
  // Preserve first-match-wins shell order while deduplicating.
  return [
    ...new Set(
      value
        .split(pathDelimiter)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  ]
}

/** Own session on POSIX so an `-i` probe can't take the launching terminal's foreground; Windows `detached` opens a console. */
export function shellProbeDetached(): boolean {
  return process.platform !== 'win32'
}

/** Build the login PATH probe in the selected shell's native syntax. */
export function shellPathProbe(shell: string): {
  args: string[]
  pathDelimiter: string
  detached: boolean
} {
  return { ...shellPathProbeCommand(shell), detached: shellProbeDetached() }
}

function shellPathProbeCommand(shell: string): { args: string[]; pathDelimiter: string } {
  if (process.platform !== 'win32') {
    if (pathWin32.basename(shell).toLowerCase() === 'nu') {
      // Nushell stores PATH as a list; POSIX quoting would print a literal.
      const command = [
        `print -n '${SHELL_PATH_DELIMITER}';`,
        'print -n ($env.PATH | str join (char esep));',
        `print -n '${SHELL_PATH_DELIMITER}'`
      ].join(' ')
      // Retain interactive login flags for $nu.is-interactive rc behavior.
      return { args: ['-ilc', command], pathDelimiter: delimiter }
    }
    const command =
      `printf '%s' '${SHELL_PATH_DELIMITER}'; printf '%s' "$PATH"; ` +
      `printf '%s' '${SHELL_PATH_DELIMITER}'`
    return { args: ['-ilc', command], pathDelimiter: delimiter }
  }
  if (resolveWindowsShellStartupFamily(shell) === 'posix') {
    // Native children cannot resolve Git Bash /c/... PATH entries.
    const command =
      `printf '%s' '${SHELL_PATH_DELIMITER}'; cygpath -wp "$PATH"; ` +
      `printf '%s' '${SHELL_PATH_DELIMITER}'`
    return { args: ['-ilc', command], pathDelimiter: ';' }
  }
  const command =
    `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ` +
    `[Console]::Write('${SHELL_PATH_DELIMITER}'); [Console]::Write($env:Path); ` +
    `[Console]::Write('${SHELL_PATH_DELIMITER}')`
  // Load profiles to capture user configuration; do not pass NoProfile.
  return { args: ['-NoLogo', '-Command', command], pathDelimiter: ';' }
}

export function spawnShellAndReadPath(
  shell: string,
  env: NodeJS.ProcessEnv
): Promise<HydrationResult> {
  return new Promise((resolve) => {
    const probe = shellPathProbe(shell)
    let finished = false
    let stdout = ''
    let timer: ReturnType<typeof setTimeout> | null = null

    let child: ChildProcess
    try {
      child = spawnProcess({
        program: shell,
        args: probe.args,
        // Preserve environment for rc setup while suppressing noisy shell stderr and ignoring stdin.
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: probe.detached
      })
    } catch {
      // Synchronous spawn failure (for example Store pwsh EPERM) must reach fallback selection.
      resolve({ segments: [], ok: false, failureReason: 'spawn_error' })
      return
    }
    const lifetime = bindShellProbeLifetime(child)

    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      child.stdout?.off('data', onStdoutData)
      child.off('error', onError)
      child.off('close', onClose)
      lifetime.release()
    }
    const finish = (result: HydrationResult): void => {
      if (finished) {
        return
      }
      finished = true
      cleanup()
      resolve(result)
    }

    timer = setTimeout(() => {
      // Bound slow rc setup so agent discovery can fall back rather than wait forever.
      lifetime.kill()
      finish({ segments: [], ok: false, failureReason: 'timeout' })
    }, SPAWN_TIMEOUT_MS)

    const onStdoutData = (chunk: Buffer): void => {
      stdout += chunk.toString('utf8')
    }

    const onError = (): void => {
      finish({ segments: [], ok: false, failureReason: 'spawn_error' })
    }

    const onClose = (): void => {
      const segments = parseCapturedPath(stdout, probe.pathDelimiter)
      if (segments.length === 0) {
        finish({ segments: [], ok: false, failureReason: 'empty_path' })
        return
      }
      finish({ segments, ok: true, failureReason: 'none' })
    }

    child.stdout?.on('data', onStdoutData)
    child.on('error', onError)
    child.on('close', onClose)
  })
}
