import '../memory/host-malloc-tunables-claim'
import { dropInheritedTopoIdentityEnv } from '../ipc/pty/host-env/inherited-topo-identity-env'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import {
  TOPOD_VERSION,
  TOPOD_VERSION_FILENAME
} from '../../shared/remote-runtime/topod-distribution/topod-artifacts'
import { installSiblingDir } from '../../shared/runtime/install-sibling-require'
import { main } from './serve-startup/topod-command-startup'
import { resolveTopodExitCode } from './serve-startup/topod-exit-code'
import { reserveServeStdoutForReadiness } from '../server/serve-stdout-boundary'
import {
  evaluateTopodNativePreflightReport,
  runTopodNativePreflightVerdict
} from './native-runtime/topod-native-preflight'
import {
  TOPOD_PROFILE_PREFLIGHT_FLAG,
  TOPOD_STARTUP_PREFLIGHT_FLAG
} from '../../shared/remote-runtime/topod-distribution/topod-profile-preflight'
import { onNodePtyLoadFailure } from '../providers/pty/node-pty-load-failure'
import {
  confirmBundledTopodStartupQualified,
  discardBundledTopodStartupQualification,
  forgetBundledTopodStartupQualification,
  preflightBundledTopodStartup,
  runTopodProfilePreflight
} from './runtime-launch/topod-profile-preflight'
import { assertTopodServerRuntime } from './runtime-launch/topod-bundled-runtime'
import {
  formatTopodNativePreflightReport,
  TOPOD_NATIVE_PREFLIGHT_FLAG
} from '../../shared/remote-runtime/topod-distribution/topod-native-preflight-report'
import {
  TOPOD_CANCEL_MANAGED_STOP_FLAG,
  TOPOD_COMPLETE_MANAGED_STOP_FLAG
} from '../../shared/remote-runtime/topod-lifecycle/topod-stop-request'
import {
  TOPOD_WINDOWS_BREAKAWAY_CONTRACT,
  WINDOWS_BREAKAWAY_LAUNCH_FLAG
} from '../../shared/remote-runtime/topod-lifecycle/windows-breakaway-launch'
import { runWindowsBreakawayLaunchIfRequested } from './runtime-launch/windows-breakaway-launcher'
import { parseArgs } from './serve-startup/topod-command-arguments'
import { TOPOD_RECLAIM_STALE_LOCK_FLAG } from '../../shared/remote-runtime/topod-lifecycle/topod-stale-lock-reclaim'
import { installFatalSignalListenerGuard } from '../crash-reporting/fatal-signal-listener-guard'
import { probeRustPtyHostReadiness } from '../pty/rust-pty-host/rust-pty-binary-path'
import { TOPOD_STARTUP_FAILURE_PREFIX } from '../../shared/remote-runtime/topod-lifecycle/topod-startup-failure'

// A fatal V8 trap must crash, never spin on a JS fault-signal listener.
installFatalSignalListenerGuard()
// Clear inherited pane/agent identity before any mode can spawn.
dropInheritedTopoIdentityEnv()

function failStartup(error: unknown): void {
  console.error(TOPOD_STARTUP_FAILURE_PREFIX, error)
  // Distinguish configuration refusals so supervisors cannot restart-spin on them.
  process.exit(resolveTopodExitCode(error))
}

// A resolved plain-Node module graph proves the build guard; skip probes, ports and data-root locks.
if (process.argv.includes('--topod-smoke-load-check')) {
  // Activation loads lazily at startup; load it here so the guard still covers its graph.
  void import('../backend/core-runtime-activation').then(() => process.exit(0), failStartup)
} else if (process.argv[2] === '--topod-structured-provider-load-check') {
  // One-shot launch and stop commands must skip server startup and preflights.
  void import('./native-runtime/topod-structured-provider-smoke')
    .then(({ smokeLoadTopodStructuredProviders }) => smokeLoadTopodStructuredProviders())
    .then(() => process.exit(0))
    .catch(failStartup)
} else if (process.argv[2] === WINDOWS_BREAKAWAY_LAUNCH_FLAG) {
  runWindowsBreakawayLaunchIfRequested(TOPOD_WINDOWS_BREAKAWAY_CONTRACT, process.argv)
} else if (
  process.argv[2] === TOPOD_COMPLETE_MANAGED_STOP_FLAG ||
  process.argv[2] === TOPOD_CANCEL_MANAGED_STOP_FLAG
) {
  void import('./host-lifecycle/managed-stop/topod-managed-stop-command').then(
    ({ runTopodManagedStopCommandAndExit }) =>
      runTopodManagedStopCommandAndExit(process.argv.slice(2))
  )
} else if (process.argv[2] === TOPOD_RECLAIM_STALE_LOCK_FLAG) {
  void import('./instance-lock/topod-stale-lock-reclaim').then(
    ({ runTopodStaleLockReclaimCommandAndExit }) =>
      runTopodStaleLockReclaimCommandAndExit(process.argv.slice(2))
  )
} else {
  startTopodProcess()
}

async function readTopodCliVersion(): Promise<string> {
  try {
    const raw = (
      await readFile(join(installSiblingDir(dirname(__filename)), TOPOD_VERSION_FILENAME), 'utf8')
    ).trim()
    if (raw) {
      return raw
    }
  } catch {
    // Fall back to the compiled version constant when `.version` is absent (dev runs).
  }
  return TOPOD_VERSION
}

function startTopodProcess(): void {
  try {
    const argv = process.argv.slice(2)
    if ((argv.includes('--version') || argv.includes('-v')) && parseArgs(argv).version) {
      void readTopodCliVersion().then((version) => {
        process.stdout.write(`${version}\n`)
        process.exit(0)
      }, failStartup)
      return
    }
    if ((argv.includes('--help') || argv.includes('-h')) && parseArgs(argv).help) {
      void main(argv).catch(failStartup)
      return
    }
    assertTopodServerRuntime()
    const flag = process.argv[2]
    if (flag === TOPOD_NATIVE_PREFLIGHT_FLAG && process.argv.length === 3) {
      void evaluateTopodNativePreflightReport()
        .then(({ status, reason }) => {
          const report = formatTopodNativePreflightReport(status, reason)
          process.stdout.write(`${report}\n`, () => process.exit(0))
        })
        .catch(failStartup)
    } else if (
      (flag === TOPOD_STARTUP_PREFLIGHT_FLAG && process.argv.length === 4) ||
      (flag === TOPOD_PROFILE_PREFLIGHT_FLAG &&
        (process.argv.length === 4 || process.argv.length === 5))
    ) {
      void runTopodProfilePreflight(process.argv[3], {
        nativeFeatures: flag === TOPOD_PROFILE_PREFLIGHT_FLAG,
        servedUserDataPath: process.argv[4]
      })
        // The owner reads EOF; lingering native handles must not keep this probe alive.
        .then(() => process.stdout.write('', () => process.exit(0)))
        .catch(failStartup)
    } else {
      // Stdout is the readiness API; send incidental diagnostics to stderr.
      reserveServeStdoutForReadiness()
      void preflightBundledTopodStartup()
        .then(async (qualified) => {
          onNodePtyLoadFailure(() => void discardBundledTopodStartupQualification())
          // Probe before deferred node-pty loading can crash this process; skip when a slot already
          // qualified on this unchanged host or the Rust topo-terminal-host binary passes its probe.
          const rustPtyHost = qualified ? 'ready' : await probeRustPtyHostReadiness()
          if (
            runTopodNativePreflightVerdict({ qualified: rustPtyHost === 'ready', rustPtyHost }) !==
            'ok'
          ) {
            forgetBundledTopodStartupQualification()
          }
          return main()
        })
        .then(confirmBundledTopodStartupQualified)
        .catch(failStartup)
    }
  } catch (error) {
    failStartup(error)
  }
}
