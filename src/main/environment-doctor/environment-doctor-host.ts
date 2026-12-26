import { access, mkdtemp, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  findCommandsOnLocalPath,
  resolveCommandOnLocalPath
} from '../command-path/command-path-resolver'
import { hydrateShellPathForAgentDetection } from '../command-path/agent-detection-shell-path'
import { buildLocalPreflightEnv } from '../preflight/preflight-local-env'
import { withWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { detectInstalledAgents } from '../preflight/installed-agent-detection'
import { refreshGitBashPathAsync } from '../pty/shell-startup/git-bash'
import {
  buildPosixRunnerScript,
  buildWindowsRunnerScript
} from '../workspace-hooks/setup-runner-script-text'
import { getSetupEnvVars } from '../workspace-hooks/setup-hook-env-vars'
import { decodeShellOutputTail } from '../windows/windows-shell-output-decoding'
import { gitCredentialPromptGuardEnv } from '../../shared/git/commands/git-credential-prompt-env'
import { scriptDeclaresPosixShell } from '../../shared/workspace-setup/setup-script-shebang'
import type { EnvironmentDoctorCommandResult, EnvironmentDoctorDeps } from './environment-doctor'

const SETUP_TIMEOUT_MS = 30 * 60_000
const SETUP_OUTPUT_BYTES = 256 * 1024
// A model list is a few KB; the URL comes from the worktree's OpenCode config.
const MODEL_LIST_MAX_BYTES = 4 * 1024 * 1024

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
    const env = options.guardGitPrompts
      ? { ...gitCredentialPromptGuardEnv(rawEnv), LC_ALL: 'C', LANGUAGE: 'C' }
      : rawEnv
    // Windows npm shims are .cmd files that a bare name cannot spawn.
    const resolved =
      process.platform === 'win32'
        ? ((await resolveCommandOnLocalPath(program, { env: withWindowsDiscoveryPath(rawEnv) })) ??
          program)
        : program
    return toResult(
      await runProcess(
        { program: resolved, args, cwd: options.cwd, env, timeoutMs: options.timeoutMs },
        'tail'
      )
    )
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
    fetchJson: async (url, { timeoutMs }) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
      // Only a 200 body is used; reading others could stall and hide a 401/403.
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined)
        return { status: response.status, body: null }
      }
      // A stalled or oversized body rejects here, so the caller reports why; only bad JSON
      // becomes null.
      const text = await readTextUpTo(response, MODEL_LIST_MAX_BYTES)
      return { status: response.status, body: parseJsonOrNull(text) }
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
        return toResult({
          ...result,
          stdout: decodeShellOutputTail(
            result.stdoutBytes ?? Buffer.alloc(0),
            result.stdoutTruncated === true
          ),
          stderr: decodeShellOutputTail(
            result.stderrBytes ?? Buffer.alloc(0),
            result.stderrTruncated === true
          )
        })
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  }
}

async function readTextUpTo(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    return ''
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      // TextDecoder drops a leading BOM, as response.text() does.
      return new TextDecoder().decode(Buffer.concat(chunks))
    }
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error(`model list response is larger than ${maxBytes / (1024 * 1024)} MiB`)
    }
    chunks.push(value)
  }
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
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
