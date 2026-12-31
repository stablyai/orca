import { claudeAuthStatusRenewalDue } from '../claude-accounts/runtime-auth/claude-login-renewal-due'
import { access, mkdtemp, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { resolveClaudeCommandAsync, resolveCodexCommandAsync } from '../codex-cli/command'
import {
  findCommandsOnLocalPath,
  resolveCommandOnLocalPath
} from '../command-path/command-path-resolver'
import { hydrateShellPathForAgentDetection } from '../command-path/agent-detection-shell-path'
import { buildLocalPreflightEnv } from '../preflight/preflight-local-env'
import {
  readWindowsDiscoveryPath,
  withWindowsDiscoveryPath
} from '../pty/environment/windows-app-path'
import { detectInstalledAgents } from '../preflight/installed-agent-detection'
import { refreshGitBashPathAsync } from '../pty/shell-startup/git-bash'
import {
  buildPosixRunnerScript,
  buildWindowsRunnerScript
} from '../workspace-hooks/setup-runner-script-text'
import { getSetupEnvVars } from '../workspace-hooks/setup-hook-env-vars'
import { decodeShellOutputTail } from '../windows/windows-shell-output-decoding'
import { gitCredentialPromptGuardEnv } from '../../shared/git/commands/git-credential-prompt-env'
import { withCliRuntimeOnPathAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { pathEnvRelativeTo } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { boundWindowsPathEnv } from '#shared/shell/launch/windows-path-budget'
import { scriptDeclaresPosixShell } from '../../shared/workspace-setup/setup-script-shebang'
import type { EnvironmentDoctorCommandResult, EnvironmentDoctorDeps } from './environment-doctor'

const SETUP_TIMEOUT_MS = 30 * 60_000
const SETUP_OUTPUT_BYTES = 256 * 1024
// Longer than runProcess can take to end a tree once the command times out.
const TREE_KILL_ALLOWANCE_MS = 30_000

/** Real host I/O for the doctor; it runs on the machine that owns the checkout. */
export function createHostEnvironmentDoctorDeps(
  options: {
    /** Long-lived servers re-read the login shell so a retry sees tools installed since startup. */
    refreshShellPath?: boolean
  } = {}
): EnvironmentDoctorDeps {
  const baseEnv = async (): Promise<NodeJS.ProcessEnv> =>
    (await buildLocalPreflightEnv()) ?? process.env
  const run: EnvironmentDoctorDeps['run'] = async (program, args, options) => {
    // Git probes also force the C locale: folder detection reads Git's English "not a git repository".
    const rawEnv = await baseEnv()
    let env = options.guardGitPrompts
      ? { ...gitCredentialPromptGuardEnv(rawEnv), LC_ALL: 'C', LANGUAGE: 'C' }
      : rawEnv
    // Even auth status can rotate a single-use login before the probe times out.
    if (program === 'claude' && args[0] === 'auth' && args[1] === 'status') {
      const deadline = AbortSignal.timeout(options.timeoutMs)
      const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
      try {
        if (await claudeAuthStatusRenewalDue(env, options.cwd, signal)) {
          return { code: null, stdout: '', stderr: '', timedOut: false, renewalDue: true }
        }
      } catch (error) {
        if (!deadline.aborted) {
          throw error
        }
        return { code: null, stdout: '', stderr: '', timedOut: true }
      }
    }
    const windows = process.platform === 'win32'
    const resolveAgent =
      program === 'claude'
        ? resolveClaudeCommandAsync
        : program === 'codex'
          ? resolveCodexCommandAsync
          : undefined
    const pathEnv = readWindowsDiscoveryPath(rawEnv)
    const onPath =
      windows || resolveAgent
        ? await resolveCommandOnLocalPath(program, {
            env: windows
              ? withWindowsDiscoveryPath(rawEnv)
              : { PATH: pathEnvRelativeTo(pathEnv ?? '/usr/bin:/bin', options.cwd) }
          })
        : null
    // Windows npm shims are .cmd files that a bare name cannot spawn.
    let resolved = windows ? (onPath ?? program) : program
    if (!onPath && resolveAgent) {
      resolved = await resolveAgent({ pathEnv, signal: options.signal })
      const pairedEnv = await withCliRuntimeOnPathAsync(resolved, env, { signal: options.signal })
      if (pairedEnv !== env) {
        boundWindowsPathEnv(pairedEnv)
        env = pairedEnv
      }
    }
    // The tree kill's own timers are unref'd, so the CLI could exit before this result arrives.
    const keepAlive = setTimeout(() => {}, options.timeoutMs + TREE_KILL_ALLOWANCE_MS)
    try {
      return toResult(
        await runProcess(
          {
            program: resolved,
            args,
            cwd: options.cwd,
            env,
            timeoutMs: options.timeoutMs,
            signal: options.signal,
            // Git leaves its ssh or HTTP helper running when only git is killed.
            terminationBarrier: options.signal !== undefined
          },
          'tail'
        )
      )
    } finally {
      clearTimeout(keepAlive)
    }
  }
  return {
    platform: process.platform,
    // Agent detection's login-shell PATH, applied before any probe so all checks agree.
    prepare: () => hydrateShellPathForAgentDetection(undefined, options.refreshShellPath === true),
    run,
    findCommands: async (commands) =>
      findCommandsOnLocalPath(commands, { env: withWindowsDiscoveryPath(await baseEnv()) }),
    detectAgents: () => detectInstalledAgents(),
    readFile: (path) => readFile(path, 'utf8').catch(() => null),
    exists: (path) =>
      access(path).then(
        () => true,
        () => false
      ),
    isDirectory: async (path) => (await stat(path).catch(() => null))?.isDirectory() ?? false,
    freeBytes: async (path) => {
      const stats = await statfs(path)
      return Number(stats.bavail) * Number(stats.bsize)
    },
    runSetupScript: async ({ worktreePath, rootPath, script }) => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-env-doctor-'))
      try {
        // Like Orca's runner: Windows uses cmd unless the script's shebang asks for a POSIX shell.
        const bash =
          process.platform !== 'win32'
            ? 'bash'
            : scriptDeclaresPosixShell(script)
              ? await refreshGitBashPathAsync()
              : null
        const runnerPath = join(dir, bash ? 'setup-runner.sh' : 'setup-runner.cmd')
        await writeFile(
          runnerPath,
          bash ? buildPosixRunnerScript(script) : buildWindowsRunnerScript(script),
          'utf8'
        )
        // Unattended like Orca's setup run: no credential prompt can wait on a terminal.
        const env = gitCredentialPromptGuardEnv({
          ...(await baseEnv()),
          ...getSetupEnvVars({ path: rootPath }, worktreePath)
        })
        // cmd.exe prints its own messages in the OEM code page, so decode the raw bytes once at the end.
        const result = await runProcess(
          {
            program: bash ?? runnerPath,
            args: bash ? [runnerPath] : [],
            cwd: worktreePath,
            env,
            timeoutMs: SETUP_TIMEOUT_MS,
            maxOutputBytes: SETUP_OUTPUT_BYTES,
            captureStdoutAsBytes: true,
            captureStderrAsBytes: true
          },
          'tail'
        )
        return {
          code: result.code,
          stdout: decodeShellOutputTail(
            result.stdoutBytes ?? Buffer.alloc(0),
            result.stdoutTruncated === true
          ),
          stderr: decodeShellOutputTail(
            result.stderrBytes ?? Buffer.alloc(0),
            result.stderrTruncated === true
          ),
          timedOut: result.timedOut
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  }
}

function toResult(result: Awaited<ReturnType<typeof runProcess>>): EnvironmentDoctorCommandResult {
  return {
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut
  }
}
