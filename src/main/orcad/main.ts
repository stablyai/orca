import { bootstrapHostProcess } from '../pty/host-env/host-process-bootstrap'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import {
  ORCAD_VERSION,
  ORCAD_VERSION_FILENAME
} from '../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { installSiblingDir } from '../../shared/runtime/install-sibling-require'
import { resolveOrcadExitCode } from './serve-startup/orcad-exit-code'
import {
  ORCAD_PROFILE_PREFLIGHT_FLAG,
  ORCAD_STARTUP_PREFLIGHT_FLAG
} from '../../shared/remote-runtime/orcad-distribution/orcad-profile-preflight-flags'
import {
  formatOrcadNativePreflightReport,
  ORCAD_NATIVE_PREFLIGHT_FLAG
} from '../../shared/remote-runtime/orcad-distribution/orcad-native-preflight-report'
import {
  ORCAD_CANCEL_MANAGED_STOP_FLAG,
  ORCAD_COMPLETE_MANAGED_STOP_FLAG
} from '../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request-flags'
import {
  ORCAD_WINDOWS_BREAKAWAY_CONTRACT,
  WINDOWS_BREAKAWAY_LAUNCH_FLAG
} from '../../shared/remote-runtime/orcad-lifecycle/windows-breakaway-launch'
import { parseArgs } from './serve-startup/orcad-command-arguments'
import { ORCAD_RECLAIM_STALE_LOCK_FLAG } from '../../shared/remote-runtime/orcad-lifecycle/orcad-stale-lock-reclaim'
import { installFatalSignalListenerGuard } from '../crash-reporting/fatal-signal-listener-guard'
import { BindAddressMissingError } from '#shared/remote-runtime/orcad-lifecycle/orcad-bind-address'
import { ORCAD_STARTUP_FAILURE_PREFIX } from '../../shared/remote-runtime/orcad-lifecycle/orcad-startup-failure'

function bootstrapOrcadHostProcess(): void {
  // Claim malloc tunables and clear inherited pane/agent identity before any mode can spawn.
  bootstrapHostProcess('orcad-main')
}

// A fatal V8 trap must crash, never spin on a JS fault-signal listener.
installFatalSignalListenerGuard()
bootstrapOrcadHostProcess()

function failStartup(error: unknown): void {
  // A supervised start repeats this one until the address exists, so leave out the stack.
  const shown = error instanceof BindAddressMissingError ? error.message : error
  console.error(ORCAD_STARTUP_FAILURE_PREFIX, shown)
  // Distinguish configuration refusals so supervisors cannot restart-spin on them.
  process.exit(resolveOrcadExitCode(error))
}

// A resolved plain-Node module graph proves the build guard; skip probes, ports and data-root locks.
if (process.argv.includes('--orcad-smoke-load-check')) {
  // Activation and one-shot modes load lazily; load them here so the guard still covers their graph.
  void Promise.all([loadServeModules(), import('./runtime-launch/windows-breakaway-launcher')])
    .then(() => import('../backend/core-runtime-activation'))
    .then(() => process.exit(0), failStartup)
} else if (process.argv[2] === '--orcad-structured-provider-load-check') {
  // One-shot launch and stop commands must skip server startup and preflights.
  void import('./native-runtime/orcad-structured-provider-smoke')
    .then(({ smokeLoadOrcadStructuredProviders }) => smokeLoadOrcadStructuredProviders())
    .then(() => process.exit(0))
    .catch(failStartup)
} else if (process.argv[2] === WINDOWS_BREAKAWAY_LAUNCH_FLAG) {
  void import('./runtime-launch/windows-breakaway-launcher').then(
    ({ runWindowsBreakawayLaunchIfRequested }) =>
      runWindowsBreakawayLaunchIfRequested(ORCAD_WINDOWS_BREAKAWAY_CONTRACT, process.argv),
    failStartup
  )
} else if (
  process.argv[2] === ORCAD_COMPLETE_MANAGED_STOP_FLAG ||
  process.argv[2] === ORCAD_CANCEL_MANAGED_STOP_FLAG
) {
  void import('./host-lifecycle/managed-stop/orcad-managed-stop-command').then(
    ({ runOrcadManagedStopCommandAndExit }) =>
      runOrcadManagedStopCommandAndExit(process.argv.slice(2))
  )
} else if (process.argv[2] === ORCAD_RECLAIM_STALE_LOCK_FLAG) {
  void import('./instance-lock/orcad-stale-lock-reclaim').then(
    ({ runOrcadStaleLockReclaimCommandAndExit }) =>
      runOrcadStaleLockReclaimCommandAndExit(process.argv.slice(2))
  )
} else {
  startOrcadProcess()
}

async function readOrcadCliVersion(): Promise<string> {
  try {
    const raw = (
      await readFile(join(installSiblingDir(dirname(__filename)), ORCAD_VERSION_FILENAME), 'utf8')
    ).trim()
    if (raw) {
      return raw
    }
  } catch {
    // Fall back to the compiled version constant when `.version` is absent (dev runs).
  }
  return ORCAD_VERSION
}

function loadServeModules() {
  return Promise.all([
    import('./runtime-launch/orcad-bundled-runtime'),
    import('../server/serve-stdout-boundary'),
    import('./runtime-launch/orcad-profile-preflight'),
    import('../providers/pty/node-pty-load-failure'),
    import('../pty/rust-pty-host/rust-pty-binary-path'),
    import('./native-runtime/orcad-native-preflight'),
    import('./serve-startup/orcad-command-startup'),
    import('../memory/idle-malloc-trim'),
    import('../crash-reporting/stdio-write-error-sink')
  ])
}

function startOrcadProcess(): void {
  try {
    const argv = process.argv.slice(2)
    if ((argv.includes('--version') || argv.includes('-v')) && parseArgs(argv).version) {
      void readOrcadCliVersion().then((version) => {
        process.stdout.write(`${version}\n`)
        process.exit(0)
      }, failStartup)
      return
    }
    if ((argv.includes('--help') || argv.includes('-h')) && parseArgs(argv).help) {
      void import('./serve-startup/orcad-command-startup')
        .then(({ main }) => main(argv))
        .catch(failStartup)
      return
    }
    const flag = process.argv[2]
    if (flag === ORCAD_NATIVE_PREFLIGHT_FLAG && process.argv.length === 3) {
      void Promise.all([
        import('./runtime-launch/orcad-bundled-runtime'),
        import('./native-runtime/orcad-native-preflight')
      ])
        .then(async ([{ assertOrcadServerRuntime }, { evaluateOrcadNativePreflightReport }]) => {
          assertOrcadServerRuntime()
          const { status, reason } = await evaluateOrcadNativePreflightReport()
          const report = formatOrcadNativePreflightReport(status, reason)
          process.stdout.write(`${report}\n`, () => process.exit(0))
        })
        .catch(failStartup)
    } else if (
      (flag === ORCAD_STARTUP_PREFLIGHT_FLAG && process.argv.length === 4) ||
      (flag === ORCAD_PROFILE_PREFLIGHT_FLAG &&
        (process.argv.length === 4 || process.argv.length === 5))
    ) {
      void Promise.all([
        import('./runtime-launch/orcad-bundled-runtime'),
        import('./runtime-launch/orcad-profile-preflight')
      ])
        .then(async ([{ assertOrcadServerRuntime }, { runOrcadProfilePreflight }]) => {
          assertOrcadServerRuntime()
          await runOrcadProfilePreflight(process.argv[3], {
            nativeFeatures: flag === ORCAD_PROFILE_PREFLIGHT_FLAG,
            servedUserDataPath: process.argv[4]
          })
          // The owner reads EOF; lingering native handles must not keep this probe alive.
          process.stdout.write('', () => process.exit(0))
        })
        .catch(failStartup)
    } else {
      void loadServeModules()
        .then(
          async ([
            { assertOrcadServerRuntime },
            { reserveServeStdoutForReadiness },
            {
              confirmBundledOrcadStartupQualified,
              discardBundledOrcadStartupQualification,
              forgetBundledOrcadStartupQualification,
              preflightBundledOrcadStartup
            },
            { onNodePtyLoadFailure },
            { probeRustPtyHostReadiness },
            { runOrcadNativePreflightVerdict },
            { main },
            { startIdleMallocTrim },
            { installStdioWriteErrorSink }
          ]) => {
            // A full log volume must not stop the server; a failed readiness write still does.
            installStdioWriteErrorSink()
            assertOrcadServerRuntime()
            // Stdout is the readiness API; send incidental diagnostics to stderr.
            reserveServeStdoutForReadiness()
            const qualified = await preflightBundledOrcadStartup()
            onNodePtyLoadFailure(() => void discardBundledOrcadStartupQualification())
            // Probe before deferred node-pty loading can crash this process; skip when a slot already
            // qualified on this unchanged host or the Rust orca-terminal-host binary passes its probe.
            const rustPtyHost = qualified ? 'ready' : await probeRustPtyHostReadiness()
            if (
              runOrcadNativePreflightVerdict({
                qualified: rustPtyHost === 'ready',
                rustPtyHost
              }) !== 'ok'
            ) {
              forgetBundledOrcadStartupQualification()
            }
            await main()
            await confirmBundledOrcadStartupQualified()
            startIdleMallocTrim()
          }
        )
        .catch(failStartup)
    }
  } catch (error) {
    failStartup(error)
  }
}
