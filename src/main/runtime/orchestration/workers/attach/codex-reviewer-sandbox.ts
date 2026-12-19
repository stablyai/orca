import { runProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { extractExecutableToken } from '../../../../../shared/agent-launch/installation/managed-agent-command-token'
import { quotePosixShell } from '../../../../../shared/shell/launch/shell-argument-quoting'
import type { AgentDetectionHost } from '../../../../preflight/workspace-agent-detection'
import { getPreflightWslTarget } from '../../../../ipc/preflight/preflight-runtime-target'
import { hydrateShellPathForAgentDetection } from '../../../../ipc/command-path/agent-detection-shell-path'
import { resolveWslExecutablePathAsync } from '../../../../wsl/execution/wsl-executable-path'
import { resolveWslInteropSpawnCwdAsync } from '../../../../wsl/execution/wsl-interop-spawn-directory'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../../../shared/shell/wsl/wsl-login-shell-command'
import { OrchestrationError } from '../../orchestration-error'

/** Whether Codex's read-only sandbox starts where the reviewer runs; null when the probe proved nothing. */
export type CodexSandboxProbe = { usable: true } | { usable: false; detail: string } | null

/** Where a reviewer's Codex runs: this Linux host, or a WSL distro of this Windows host. */
export type CodexProbeHost = { kind: 'local' } | { kind: 'wsl'; distro?: string }

// Codex's Linux sandbox (bubblewrap, landlock, seccomp) reports its own setup failures this way.
const SANDBOX_FAILURE = /bwrap|landlock|seccomp|namespace/i
const PROBE_TIMEOUT_MS = 5_000
// Every answer expires, so a host fixed (or broken) later is probed again without a restart.
const PROBE_TTL_MS = 10 * 60_000
const SANDBOX_PROBE_ARGS = ['sandbox', '-c', 'sandbox_mode="read-only"', '--', 'true']

const probes = new Map<string, { at: number; result: Promise<CodexSandboxProbe> }>()

function classify(exitCode: number | null, stderr: string): CodexSandboxProbe {
  if (exitCode === 0) {
    return { usable: true }
  }
  const failure = stderr.split('\n').find((line) => SANDBOX_FAILURE.test(line))
  // Missing binary, timeout, or a Codex without `sandbox`: not the host's sandbox failing.
  return exitCode !== null && failure ? { usable: false, detail: failure.trim() } : null
}

/** Codex's own exit, or null when it never ran to one (spawn error, timeout). */
async function probeRun(spec: ProcessSpec): Promise<CodexSandboxProbe> {
  const result = await runProcess({ ...spec, timeoutMs: PROBE_TIMEOUT_MS }).catch(() => null)
  return result && !result.timedOut ? classify(result.code, result.stderr) : null
}

function probeLocal(codex: string, env: NodeJS.ProcessEnv): Promise<CodexSandboxProbe> {
  // The terminal's shell expands `~`; a spawned program does not.
  const program = codex.startsWith('~/') ? join(homedir(), codex.slice(2)) : codex
  return probeRun({ program, args: SANDBOX_PROBE_ARGS, env })
}

/** In the distro's login shell, as the reviewer's terminal finds Codex there. */
async function probeWsl(codex: string, distro: string | undefined): Promise<CodexSandboxProbe> {
  const program = codex.startsWith('~/')
    ? `"$HOME"/${quotePosixShell(codex.slice(2))}`
    : quotePosixShell(codex)
  const command = [program, ...SANDBOX_PROBE_ARGS.map(quotePosixShell)].join(' ')
  return probeRun({
    program: await resolveWslExecutablePathAsync(),
    args: buildWslExecArgs(distro, ['sh', '-c', buildWslLoginShellCommand(command)]),
    cwd: await resolveWslInteropSpawnCwdAsync(),
    env: { ...process.env, WSL_UTF8: '1' }
  })
}

/** Runs `true` in Codex's own read-only sandbox where the reviewer runs, as `codex --sandbox
 *  read-only` would; answers are kept per host and binary for a while. */
export function probeCodexReadOnlySandbox(
  host: CodexProbeHost,
  codex: string,
  env: NodeJS.ProcessEnv
): Promise<CodexSandboxProbe> {
  const key = JSON.stringify([host, codex])
  const cached = probes.get(key)
  if (cached && Date.now() - cached.at < PROBE_TTL_MS) {
    return cached.result
  }
  const result = host.kind === 'wsl' ? probeWsl(codex, host.distro) : probeLocal(codex, env)
  probes.set(key, { at: Date.now(), result })
  return result
}

/** The host a reviewer's Codex runs on, when Orca can probe it there: SSH targets have no probe
 *  path, and native Windows and macOS (Seatbelt) do not use bubblewrap. */
export function codexProbeHost(
  host: AgentDetectionHost | null,
  platform: NodeJS.Platform = process.platform
): CodexProbeHost | null {
  if (host?.kind !== 'local') {
    return null
  }
  const runtime = host.context?.projectRuntime
  if (runtime?.status === 'repair-required') {
    return null
  }
  if (platform === 'win32') {
    const wsl = getPreflightWslTarget(host.context, platform)
    return wsl ? { kind: 'wsl', distro: wsl.distro } : null
  }
  return platform === 'linux' ? { kind: 'local' } : null
}

function hostLabel(host: CodexProbeHost): string {
  return host.kind === 'wsl'
    ? `WSL distro ${host.distro ?? '(default)'} on ${hostname()}`
    : `host ${hostname()}`
}

/**
 * A Codex reviewer is read-only only through Codex's OS sandbox (withAttachedRoleArgs). Where that
 * cannot start (no unprivileged user/network namespaces for bubblewrap) every command the reviewer
 * runs fails, so the start is refused, naming where Codex runs, before any effect. An unreadable
 * or unprobeable host refuses nothing.
 */
export async function refuseCodexReviewerWithoutSandbox(args: {
  agent: TuiAgent | undefined
  role: 'tester' | 'reviewer' | undefined
  /** Where the reviewer's workspace runs; null when unreadable. */
  launchHost: () => Promise<AgentDetectionHost | null>
  cmdOverride: () => string | undefined
  env: Record<string, string> | undefined
}): Promise<void> {
  if (args.agent !== 'codex' || args.role !== 'reviewer') {
    return
  }
  const host = codexProbeHost(await args.launchHost())
  if (!host) {
    return
  }
  if (host.kind === 'local') {
    // The terminal's login shell finds agents the daemon's own PATH may not.
    await hydrateShellPathForAgentDetection()
  }
  const codex = extractExecutableToken(args.cmdOverride(), { platform: 'linux' }) ?? 'codex'
  const probe = await probeCodexReadOnlySandbox(host, codex, { ...process.env, ...args.env })
  if (probe && !probe.usable) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Codex's read-only sandbox cannot start on ${hostLabel(host)} (${probe.detail}), and a reviewer runs only inside it. Start this reviewer with another agent, or where unprivileged user and network namespaces are allowed. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}
