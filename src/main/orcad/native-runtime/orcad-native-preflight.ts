import process from 'node:process'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import {
  formatOrcadNativePreflightReport,
  type OrcadNativePreflightReport
} from '../../../shared/remote-runtime/orcad-distribution/orcad-native-preflight-report'
import { resolveVerifiedRustPtyHostBinary } from '../../pty/rust-pty-host/rust-pty-binary-path'
import { setRuntimeTerminalUnavailableCause } from '../../runtime/terminal/launch/native-terminal-availability'
import { terminalUnavailableMessage } from '../../../shared/remote-runtime/protocol/runtime-capability-degradation'
import {
  checkNodePtyPrecondition,
  formatNodePtyPreconditionReport,
  probeLocalBuildToolchainHints,
  type NodePtyPreconditionVerdict
} from './node-pty-precondition'
import { ORCAD_EXIT_CONFIGURATION } from '../serve-startup/orcad-configuration-exit'

type NativePreflightHooks = {
  /** The slot's last launch on this unchanged host passed this probe (startup qualification). */
  qualified?: boolean
  /** Overrides Bun standalone detection (where node-pty fallback does not exist). */
  bunStandalone?: boolean
  check?: () => NodePtyPreconditionVerdict
  toolchainHints?: (platform: NodeJS.Platform) => string[]
  warn?: (message: string) => void
  fail?: (message: string) => void
  exit?: (code: number) => never
}

/** Abort proven load failures before native require; inconclusive probes may still boot. */
export function runOrcadNativePreflight(hooks: NativePreflightHooks = {}): boolean {
  return runOrcadNativePreflightVerdict(hooks) !== 'blocked'
}

/** As runOrcadNativePreflight, reporting the verdict: only an 'ok' may qualify the slot. */
export function runOrcadNativePreflightVerdict(
  hooks: NativePreflightHooks = {}
): NodePtyPreconditionVerdict['status'] {
  if (hooks.qualified) {
    // Same bytes, runtime, libc and kernel as a launch whose probe passed: skip the child (≈0.1 s).
    setRuntimeTerminalUnavailableCause(null)
    return 'ok'
  }
  const fail = hooks.fail ?? ((message: string) => console.error(message))
  const exit = hooks.exit ?? ((code: number) => process.exit(code) as never)
  if (hooks.bunStandalone ?? isBunStandaloneRuntime()) {
    setRuntimeTerminalUnavailableCause({
      reason: 'load_failed',
      detail: 'rust_pty_host_unavailable'
    })
    fail('orcad: rust_pty_host_unavailable — bundled orca-terminal-host failed its readiness probe')
    exit(ORCAD_EXIT_CONFIGURATION)
    return 'blocked'
  }
  const check = hooks.check ?? checkNodePtyPrecondition
  const warn = hooks.warn ?? ((message: string) => console.warn(message))
  const verdict = check()

  if (verdict.status === 'ok') {
    // Clear stale degradation when this process probes successfully again.
    // a cause, and status.get must not keep reporting a degradation that no longer holds.
    setRuntimeTerminalUnavailableCause(null)
    return 'ok'
  }

  const reason = verdict.reason ?? 'unknown'
  setRuntimeTerminalUnavailableCause({
    reason,
    ...(verdict.detail ? { detail: verdict.detail } : {})
  })
  const message = terminalUnavailableMessage(reason, verdict.detail)

  if (verdict.status === 'blocked') {
    const hints = (hooks.toolchainHints ?? probeLocalBuildToolchainHints)(verdict.abi.platform)
    fail(`orcad: ${formatNodePtyPreconditionReport(verdict, message, hints)}`)
    exit(ORCAD_EXIT_CONFIGURATION)
    return 'blocked'
  }

  // Spawn faults permit other RPCs; inconclusive probes cannot justify refusing startup.
  // host can still serve around; the second established nothing, and refusing to boot on
  // an inconclusive probe would take down hosts that work.
  warn(`orcad: ${formatNodePtyPreconditionReport(verdict, message)}`)
  return verdict.status
}

type NativePreflightReportDeps = {
  resolveVerifiedRustBinary?: () => Promise<string | null>
  isBunStandalone?: () => boolean
  checkNodePty?: () => Promise<NodePtyPreconditionVerdict> | NodePtyPreconditionVerdict
}

/** Actively probes Rust PTY host readiness before reporting ok; falls back to node-pty only on Node. */
export async function evaluateOrcadNativePreflightReport(
  deps: NativePreflightReportDeps = {}
): Promise<OrcadNativePreflightReport> {
  const rustBin = await (deps.resolveVerifiedRustBinary ?? resolveVerifiedRustPtyHostBinary)()
  if (rustBin) {
    return { type: 'orcad_native_preflight', status: 'ok', reason: null }
  }
  if ((deps.isBunStandalone ?? isBunStandaloneRuntime)()) {
    return {
      type: 'orcad_native_preflight',
      status: 'blocked',
      reason: 'rust_pty_host_unavailable'
    }
  }
  const verdict = await (deps.checkNodePty ?? checkNodePtyPrecondition)()
  return {
    type: 'orcad_native_preflight',
    status: verdict.status,
    reason: verdict.reason ?? null
  }
}

export async function runOrcadNativePreflightReport(
  deps: NativePreflightReportDeps = {}
): Promise<string> {
  const report = await evaluateOrcadNativePreflightReport(deps)
  return formatOrcadNativePreflightReport(report.status, report.reason)
}
