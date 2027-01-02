import { bootstrapHostProcess } from '../pty/host-env/host-process-bootstrap'
import { parseArgs } from './launch/daemon-command-arguments'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { removeLeftoverHandoverBundles } from './terminal-host/leftover-handover-bundles'
import { startDaemon, type DaemonHandle } from './server/daemon-main'
import { loadDaemonSocketBindRefusal } from './endpoint/publication/daemon-unix-socket-path'
import { createPtySubprocess } from './pty-subprocess/pty-subprocess'
import { warmWindowsConptyOnce } from './pty-subprocess/windows-conpty-warmup'
import {
  configureDetachedRustPtyHost,
  shutdownSharedRustPtyHostClient,
  warmDetachedRustPtyHost
} from '../pty/rust-pty-host/pty-backend'
import { probeRustPtyHostReadiness } from '../pty/rust-pty-host/rust-pty-binary-path'
import { isBunStandaloneRuntime } from '#shared/runtime/bun-compiled-executable'
import { createDaemonFileLog, createNoopDaemonFileLog } from './observability/daemon-file-log'
import { PROTOCOL_VERSION } from './protocol/daemon-protocol-version'
import { detectOwnCgroupScopeUnit, ownFreshDaemonScope } from './process-scopes/daemon-cgroup-scope'
import {
  buildTerminalHostScopeLaunchSpec,
  createTerminalHostScopeController,
  terminalHostOwnerFilePath
} from './process-scopes/terminal-host-scope'
import {
  daemonEndpointUnavailableExitCode,
  DaemonEndpointUnavailableError
} from './endpoint/publication/daemon-endpoint-ownership'
import {
  prepareMacosTccLoginShell,
  probeMacosLoginSessionAlive
} from '../providers/shell-launch/macos/tcc-login-shell'
import { MacosLoginSessionDeathWatch } from './process-scopes/macos-login-session-death-watch'
import { readCurrentProcessMacSystemResolverHealth } from './health/macos-system-resolver-health'
import {
  readCurrentDaemonReadyIdentity,
  reportDaemonReady
} from './endpoint/identity/daemon-ready-identity'
import { publishDaemonPidFile } from './launch/daemon-spawner'
import { readSystemBootId } from '../system/system-boot'
import { startBunDaemonRun, type BunDaemonRunRecord } from './launch/bun-daemon-run-record'
import {
  initializeTerminalScopes,
  setTerminalScopeHost,
  wrapProviderOwnerInTerminalScope
} from './process-scopes/terminal-scopes-runtime'
import { installProviderOwnerScope } from '../provider-process/provider-process-spawn'
import {
  isNativePtyException,
  uncaughtExceptionLogDetails
} from './pty-subprocess/daemon-native-pty-exception'
import { startDaemonScopeDeathWatch } from './process-scopes/daemon-scope-death-watch'
import { holdWindowsParentProcess } from '../windows/windows-host-job'
import { isWindowsProcessTableAvailable } from '../windows/windows-process-table'
import { primeWindowsEnvironmentRegistryBaseline } from '../pty/environment/windows-environment-registry'
import { leaseAppImageGenerationForCurrentProcess } from '../cli/appimage/appimage-generation-lease'
import { createDaemonShutdownDeadline } from './launch/daemon-shutdown-deadline'
import { setDaemonProcessName } from './daemon-process-name'
import { startIdleMallocTrim } from '../memory/idle-malloc-trim'

// Far below the launcher's 4 s deadline: a slow host proves nothing and must not fail the start.
const TERMINAL_HOST_PROBE_MS = 1_000

async function main(): Promise<void> {
  bootstrapHostProcess('daemon-entry')
  // The parent closes startup stderr after readiness; later EPIPE errors must not kill the daemon.
  process.stderr.on('error', () => {})
  holdWindowsParentProcess()
  setDaemonProcessName()

  const {
    socketPath,
    tokenPath,
    pidPath,
    launchNonce,
    entryPath,
    appVersion,
    spawnerExecPath,
    loginSessionWatch,
    freshDaemonScope,
    logFilePath
  } = parseArgs(process.argv.slice(2))
  const startedAtMs = Date.now() - process.uptime() * 1000
  // Keep the extracted AppImage generation alive after its launcher exits.
  void leaseAppImageGenerationForCurrentProcess()
  // The boot id lets a later boot read this record as gone even when another process reuses its pid.
  const [readyIdentity, bootId] = await Promise.all([
    readCurrentDaemonReadyIdentity(startedAtMs),
    readSystemBootId()
  ])
  const daemonLog = logFilePath ? createDaemonFileLog(logFilePath) : createNoopDaemonFileLog()
  daemonLog.log('startup', { protocolVersion: PROTOCOL_VERSION, socketPath })
  // Log writes are async; every exit, including process.exit below, flushes the queued tail.
  process.once('exit', () => daemonLog.close())
  const daemonScope = ownFreshDaemonScope(freshDaemonScope === true, launchNonce)
  const log: typeof daemonLog.log = (event, details) => daemonLog.log(event, details)
  const processCeiling = initializeTerminalScopes(daemonScope, log)
  // Relayed chat agents join the terminal slice too, so a heavy one cannot starve the daemon.
  installProviderOwnerScope((file, args, env) => wrapProviderOwnerInTerminalScope(file, args, env))
  const runtimeDir = dirname(tokenPath)
  const ownerFilePath = terminalHostOwnerFilePath(runtimeDir)
  startDaemonScopeDeathWatch({ daemonScope, ownerFilePath, log })
  // Detached orca-terminal-host lives alongside daemon endpoints in its own scope so PTYs survive upgrades.
  const hostScopeController = createTerminalHostScopeController({
    daemonScope,
    ownerId: process.platform === 'linux' ? null : launchNonce,
    ownerFilePath,
    setSliceHost: setTerminalScopeHost,
    log
  })
  // Bun has no other way to open a terminal. Without the host this start must fail, so the launcher uses Node.
  const terminalHost =
    process.platform === 'linux' && isBunStandaloneRuntime()
      ? probeRustPtyHostReadiness(undefined, { timeoutMs: TERMINAL_HOST_PROBE_MS })
      : null
  // The terminal host's socket has to leave a filesystem that refused this daemon's.
  await loadDaemonSocketBindRefusal(runtimeDir)
  configureDetachedRustPtyHost(runtimeDir, {
    ...(daemonScope
      ? {
          wrapLaunch: (program, args) =>
            buildTerminalHostScopeLaunchSpec(program, args, randomUUID(), process.env)
        }
      : {}),
    ...hostScopeController
  })
  // Detached stderr is unavailable; retain TCC preflight failures in diagnostic logs.
  const runMacosLoginPreflight = async (): Promise<void> => {
    const outcome = await prepareMacosTccLoginShell()
    if (outcome && !outcome.ok) {
      daemonLog.log('macos-login-preflight', { ok: outcome.ok, reason: outcome.reason })
    }
  }
  // Warm the PAM probe before the first terminal spawn pays its latency.
  void runMacosLoginPreflight()

  // Suppress native PTY callback exceptions to preserve other sessions; rethrow unrelated errors.
  process.on('uncaughtException', (err) => {
    const msg = err?.message ?? ''
    if (isNativePtyException(err)) {
      daemonLog.log('uncaught-exception-suppressed', { name: err?.name, message: msg })
      console.error('[daemon] Native PTY exception (suppressed):', err)
      return
    }
    daemonLog.log('uncaught-exception-fatal', uncaughtExceptionLogDetails(err))
    // Rethrowing from this handler skips 'exit' listeners.
    daemonLog.close()
    console.error('[daemon] Uncaught exception (fatal):', err)
    throw err
  })

  let daemon: DaemonHandle | null = null
  let deathWatch: MacosLoginSessionDeathWatch | null = null
  let shuttingDown = false
  let daemonRun: BunDaemonRunRecord | null = null
  const shutdownDeadline = createDaemonShutdownDeadline(daemonLog, () => daemon)
  const beginShutdown = (): void => {
    shuttingDown = true
    daemonRun?.end()
    shutdownDeadline.start()
    // Mark the stop before teardown: losing the AppImage mount to scope shutdown can interrupt it with SIGBUS.
    daemon?.recordStopRequested()
    deathWatch?.stop()
  }

  const finishHostShutdown = (): void => {
    // Keep the original deadline while the PTY host detaches, even after the server has closed.
    void shutdownSharedRustPtyHostClient().finally(() => shutdownDeadline.finish())
  }

  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) {
      return
    }
    beginShutdown()
    daemonLog.log('shutdown', { reason })
    try {
      if (daemon) {
        await daemon.shutdown()
        daemon = null
      }
      // macOS logout sends SIGTERM; a host outliving it would start every shell in the dead login session.
      await shutdownSharedRustPtyHostClient({ forceKill: process.platform === 'darwin' })
    } catch (err) {
      daemonLog.log('shutdown-error', { message: (err as Error)?.message })
    } finally {
      shutdownDeadline.finish()
    }
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGINT', () => void shutdown('SIGINT'))

  // Inject verdicts for e2e: fabricating macOS audit-session death requires privileged PAM teardown.
  const e2eProbeFile = process.env.ORCA_E2E_LOGIN_SESSION_PROBE_FILE
  const readE2eVerdict = (): string => {
    try {
      return readFileSync(e2eProbeFile as string, 'utf8').trim()
    } catch {
      return ''
    }
  }
  deathWatch =
    loginSessionWatch && process.platform === 'darwin'
      ? new MacosLoginSessionDeathWatch({
          probeLoginSession: e2eProbeFile
            ? async () => {
                const verdict = readE2eVerdict()
                if (verdict === 'alive') {
                  return { ok: true, conclusive: true, reason: 'accepted' }
                }
                if (verdict === 'dead') {
                  return { ok: false, conclusive: true, reason: 'rejected' }
                }
                return { ok: false, conclusive: false, reason: 'timeout' }
              }
            : probeMacosLoginSessionAlive,
          readResolverHealth: e2eProbeFile
            ? async () => {
                const verdict = readE2eVerdict()
                return verdict === 'dead' || verdict === 'hang' ? 'unhealthy' : 'healthy'
              }
            : readCurrentProcessMacSystemResolverHealth,
          ...(e2eProbeFile
            ? {
                timing: {
                  periodicProbeMs: 2_000,
                  rejectionRecheckMs: 500,
                  minimumRejectionSpanMs: 2_000,
                  ptyExitDebounceMs: 200,
                  clientActivityMinGapMs: 1_000,
                  minProbeGapMs: 100
                }
              }
            : {}),
          log: daemonLog,
          onRetire: (details) => {
            shuttingDown = true
            daemonLog.log('login-session-dead-retire', details)
            daemon?.recordOrderlyExit()
            daemonRun?.end()
            // Skip PTY teardown so replacement daemons cold-restore scrollback from unclean session metadata.
            process.exit(1)
          }
        })
      : null

  if ((await terminalHost) === 'unavailable') {
    throw new Error('orca-terminal-host is missing or cannot run')
  }
  // Capture startup registry env before the server accepts spawns so session overrides stay protected.
  primeWindowsEnvironmentRegistryBaseline()
  daemon = await startDaemon({
    socketPath,
    tokenPath,
    providerSpawn:
      process.platform === 'darwin' &&
      process.ppid === 1 &&
      process.env.ORCA_PROVIDER_HOST === '1' &&
      process.execPath.endsWith('/Orca Agents.app/Contents/MacOS/Orca Agents'),
    ...(pidPath ? { pidPath } : {}),
    ...(launchNonce ? { launchNonce } : {}),
    ...(pidPath ? { startedAtMs } : {}),
    ...(entryPath ? { entryPath } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(spawnerExecPath ? { spawnerExecPath } : {}),
    ...(launchNonce
      ? {
          publishEndpointOwnership: (targetPidPath?: string) => {
            const effectivePidPath = targetPidPath || pidPath
            if (!effectivePidPath) {
              return
            }
            const rebound = Boolean(pidPath && effectivePidPath !== pidPath)
            publishDaemonPidFile(effectivePidPath, {
              ...readyIdentity,
              ...(bootId ? { bootId } : {}),
              ...(entryPath ? { entryPath } : {}),
              ...(appVersion ? { appVersion } : {}),
              ...(spawnerExecPath ? { spawnerExecPath } : {}),
              ...(rebound ? { launchSocketPath: socketPath, launchTokenPath: tokenPath } : {}),
              // Record actual cgroup membership rather than unverified launcher intent.
              cgroupUnit: detectOwnCgroupScopeUnit(),
              processCeiling,
              launchNonce
            })
          }
        }
      : {}),
    log: daemonLog,
    preparePtySpawn: runMacosLoginPreflight,
    ...(deathWatch
      ? {
          onPtySessionExit: () => deathWatch.notifyPtyExit(),
          onAuthenticatedClientPair: () => deathWatch.notifyClientActivity()
        }
      : {}),
    spawnSubprocess: (opts) =>
      createPtySubprocess({
        ...opts,
        ...(process.platform === 'darwin'
          ? {
              onMacosTccSpawnStrategy: (strategy) =>
                daemonLog.log('macos-tcc-pty-spawn', { strategy })
            }
          : {})
      }),
    onIdleShutdown: () => {
      deathWatch?.stop()
      shuttingDown = true
      daemonLog.log('shutdown', { reason: 'idle' })
      finishHostShutdown()
    },
    onRpcShutdown: finishHostShutdown,
    onShutdownRequested: beginShutdown,
    onParkWithoutExit: () => shutdownDeadline.cancel()
  })
  shutdownDeadline.exitIfStarted()
  deathWatch?.start()

  const isBun = 'bun' in process.versions
  const startRun = (): BunDaemonRunRecord | null => {
    if (!launchNonce) {
      return null
    }
    process.once('exit', (code) => {
      if (code === 0) {
        daemonRun?.end()
      }
    })
    return startBunDaemonRun(
      runtimeDir,
      {
        ...readyIdentity,
        bootId,
        launchNonce,
        socketPath,
        tokenPath,
        ...(appVersion ? { appVersion } : {})
      },
      isBun ? 'bun' : 'node'
    )
  }
  if (isBun) {
    daemonRun = startRun()
  }
  reportDaemonReady(readyIdentity, daemonLog)
  // Node's only counts crashes, so nobody waits for it. On macOS launchd reports how a daemon ended.
  if (!isBun && process.platform !== 'darwin') {
    daemonRun = startRun()
  }

  if (process.platform === 'linux' && daemonScope) {
    // Warm the scoped detached Rust PTY host and bound slice off the first-terminal path.
    void warmDetachedRustPtyHost()
  }
  warmWindowsConptyOnce()
  if (isBun) {
    daemonRun?.addSignIn()
  }
  startIdleMallocTrim()
  void removeLeftoverHandoverBundles(runtimeDir)
  // Log native-addon availability without stderr and pay dlopen cost before the first teardown.
  if (process.platform === 'win32') {
    daemonLog.log('windows-process-table', { native: isWindowsProcessTableAvailable() })
  }
}

// Tests and build-orcad.mjs load checks import this module without starting a daemon.
if (!process.env.VITEST && !process.env.ORCA_DAEMON_ENTRY_LOAD_CHECK) {
  main().catch((err) => {
    console.error('[daemon] Fatal:', err)
    if (err instanceof DaemonEndpointUnavailableError) {
      // The launcher settles on exit, which can precede IPC delivery; carry endpoint-race status in the exit code.
      process.send?.({ type: 'endpoint-unavailable', reason: err.reason })
      process.exit(daemonEndpointUnavailableExitCode(err.reason))
    }
    process.exit(1)
  })
}
