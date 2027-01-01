import { constants, type Stats } from 'node:fs'
import { access, open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseSafeAgentInvocation } from '#shared/agent-launch/startup/agent-executable-args'
import {
  startupProgramTokenIndex,
  withPowerShellCallOperator
} from '#shared/agent-launch/startup/powershell-call-operator'
import {
  buildShellCommandFromArgv,
  quoteStartupArg,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { escapeWindowsPowerShellPrompt } from '#shared/agent-launch/startup/windows-powershell-prompt-quotes'
import { msysDrivePathToWindows } from '#shared/file-access/cross-platform-path'
import { toWslExecutionSpace } from '#shared/file-access/wsl-paths'
import { buildPosixCommandPathLookupScript } from '#shared/shell/command-resolution/posix-command-path-lookup'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { hasControlByte } from '#shared/shell/launch/startup-command-submission'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { withWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { runAsWslLaunchUserAct } from '../wsl/discovery/wsl-background-exec-gate'
import { cachedPersistedWindowsPathSegments } from '../pty/environment/windows-environment-path'
import { mergeWindowsPathSegments } from '../pty/environment/windows-path-segment-merge'
import {
  readGuestWindowsDriveMountsAsync,
  withoutWindowsDriveMountDirs
} from '../wsl/filesystem/wsl-guest-windows-drive-path'
import type { WslPreflightTarget } from './preflight-wsl-agent-detection'
import { runPreflightCommandInWsl } from './preflight-wsl-command'
import { rethrowWslRefusal } from './preflight-wsl-stop-check'

// Smallstep also installs a program named step. Never run a candidate to identify it.
const STEP_CODE = ['AI coding assistant', '.stepcode/config.toml']
const SMALLSTEP = 'plumbing for distributed systems'
const OVERLAP = Math.max(...STEP_CODE.map((s) => s.length), SMALLSTEP.length) - 1

function stamp(file: Stats): string {
  return [file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs, file.mode].join(':')
}

let lastScan: { path: string; stamp: string; matches: boolean } | undefined

async function isStepCode(file: string): Promise<boolean> {
  const before = await stat(file)
  if (!before.isFile()) {
    return false
  }
  const key = stamp(before)
  if (lastScan?.path === file && lastScan.stamp === key) {
    return lastScan.matches
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    if (stamp(await handle.stat()) !== key) {
      return false
    }
    const missing = new Set(STEP_CODE)
    const buffer = Buffer.allocUnsafe(Math.min(before.size, 1024 * 1024))
    let offset = 0
    while (offset < before.size) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
      if (bytesRead === 0) {
        return false
      }
      const chunk = buffer.subarray(0, bytesRead)
      if (chunk.includes(SMALLSTEP)) {
        return false
      }
      for (const marker of missing) {
        if (chunk.includes(marker)) {
          missing.delete(marker)
        }
      }
      // Markers can straddle two reads.
      offset += offset + bytesRead === before.size ? bytesRead : Math.max(1, bytesRead - OVERLAP)
    }
    if (stamp(await stat(file)) !== key) {
      return false
    }
    lastScan = { path: file, stamp: key, matches: missing.size === 0 }
    return lastScan.matches
  } finally {
    await handle.close()
  }
}

async function resolveWslStep(
  target: WslPreflightTarget,
  program: string,
  expandHome: boolean,
  env?: NodeJS.ProcessEnv
): Promise<string | null> {
  const lookup = buildPosixCommandPathLookupScript(
    { kind: 'shell-variable', name: 'program' },
    { skipWindowsMountDirs: true }
  )
  const home =
    expandHome && env?.WSLENV?.split(':').some((key) => /^HOME(?:\/[^w]*)?$/.test(key)) && env.HOME
  if (home && !path.posix.isAbsolute(home)) {
    return null
  }
  const requested = expandHome
    ? `${home ? quotePosixShell(home) : '"$HOME"'}/${quotePosixShell(program.slice(2))}`
    : quotePosixShell(program)
  const contains = (marker: string) => `command -p grep -aFq ${quotePosixShell(marker)} -- "$file"`
  const script = [
    `program=${requested}`,
    lookup,
    '[ -f "$resolved" ] && [ -x "$resolved" ] || exit 1',
    'file=$(command -p readlink -f -- "$resolved") || exit 1',
    'export LC_ALL=C',
    `${contains(SMALLSTEP)}; [ "$?" = 1 ] || exit 1`,
    ...STEP_CODE.map((marker) => `${contains(marker)} || exit 1`),
    'printf "%s" "$file"'
  ].join('\n')
  const { stdout } = await runPreflightCommandInWsl(target, script, 10000)
  return path.posix.isAbsolute(stdout) ? stdout : null
}

type StepCodeTarget = {
  shell: AgentStartupShell
  powerShellGate?: boolean
  cwd?: string
  wsl?: WslPreflightTarget | null
  env?: NodeJS.ProcessEnv
  allowWslStart?: boolean
}

/** Resolve the direct Step Code command on the execution host and pin only its executable token. */
export async function resolveStepCodeCommand(
  command: string,
  target: StepCodeTarget
): Promise<string | null> {
  const { shell, wsl } = target
  const invocation = parseSafeAgentInvocation(command, shell, startupProgramTokenIndex)
  if (!invocation) {
    return null
  }
  const { start, inner, parsed, head } = invocation
  let program = parsed.tokens[head]
  const span = parsed.spans[head]
  if (!program || span.shellExpands || span.unquotedShellSyntax || hasControlByte(program)) {
    return null
  }
  const raw = inner.slice(span.start, span.end)
  const expandHome =
    raw.startsWith('~/') || (!wsl && process.platform === 'win32' && raw.startsWith('~\\'))
  const paths = wsl ? path.posix : path
  if (
    !expandHome &&
    !paths.isAbsolute(program) &&
    (program.includes('/') || program.includes(paths.sep))
  ) {
    const cwd = wsl && target.cwd ? toWslExecutionSpace(target.cwd) : target.cwd
    if (!cwd || !paths.isAbsolute(cwd) || invocation.unsafeSetupDir) {
      return null
    }
    // Leave link/../step intact until the filesystem has followed the symlink.
    program = paths.resolve(cwd, ...invocation.setupDirs) + paths.sep + program
  }
  try {
    let file: string | null
    if (wsl) {
      file = await runAsWslLaunchUserAct(
        { isWsl: true, passiveRestore: !target.allowWslStart, distro: wsl.distro },
        () => resolveWslStep(wsl, program, expandHome, target.env)
      )
    } else {
      const env = overlayEnvironmentVariables(
        withWindowsDiscoveryPath(process.env) ?? process.env,
        withWindowsDiscoveryPath(target.env),
        process.platform
      )
      if (process.platform === 'win32') {
        if (shell === 'posix') {
          program = msysDrivePathToWindows(program)
        }
        // Both detection and PTY preparation already hydrate the registry PATH.
        mergeWindowsPathSegments(env, cachedPersistedWindowsPathSegments(), 'win32', process.env)
      } else if (env.PATH) {
        env.PATH = withoutWindowsDriveMountDirs(env.PATH, await readGuestWindowsDriveMountsAsync())
      }
      const home = process.platform === 'win32' ? homedir() : env.HOME || homedir()
      const executable = expandHome ? home + program.slice(1) : program
      const direct = process.platform !== 'win32' && path.isAbsolute(executable)
      if (direct) {
        await access(executable, constants.X_OK)
      }
      const resolved = direct ? executable : await resolveCommandOnLocalPath(executable, { env })
      file = resolved && (await realpath(resolved))
      if (file && !(await isStepCode(file))) {
        return null
      }
    }
    if (!file || hasControlByte(file)) {
      return null
    }
    // A cmd pane's setup gate evaluates the stored line in Windows PowerShell 5.1.
    if (target.powerShellGate && shell === 'cmd') {
      if (inner !== command || parsed.spans.some((s) => s.shellExpands)) {
        return null
      }
      const line = buildShellCommandFromArgv([file, ...parsed.tokens.slice(1)], 'powershell')
      return escapeWindowsPowerShellPrompt(line, 'step.code', [])
    }
    const pinned = inner.slice(0, span.start) + quoteStartupArg(file, shell) + inner.slice(span.end)
    return (
      command.slice(0, start) +
      withPowerShellCallOperator(pinned, shell) +
      command.slice(start + inner.length)
    )
  } catch (error) {
    rethrowWslRefusal(error)
    return null
  }
}
