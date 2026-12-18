import { claimHostMallocTunables } from '../memory/host-malloc-tunables'
import { withHostProcessBootstrap } from '../ipc/pty/host-env/host-process-bootstrap'
import { dropInheritedOrcaIdentityEnv } from '../ipc/pty/host-env/inherited-orca-identity-env'
import { leaseAppImageGenerationForCurrentProcess } from '../cli/appimage/appimage-generation-lease'
import { readCurrentProcessMacSystemResolverHealth } from '../network/macos-system-resolver-health'
import { probeMacosLoginSessionAlive } from '../providers/shell-launch/macos/tcc-login-shell'
import { setDaemonProcessName } from './daemon-process-name'
import {
  readCurrentDaemonReadyIdentity,
  reportDaemonReady
} from './endpoint/identity/daemon-ready-identity'
import {
  DAEMON_EXIT_ENDPOINT_OCCUPIED,
  DaemonEndpointUnavailableError
} from './endpoint/publication/daemon-endpoint-ownership'
import { parseArgs } from './launch/daemon-command-arguments'
import { createDaemonShutdownDeadline } from './launch/daemon-shutdown-deadline'
import { publishDaemonPidFile } from './launch/daemon-spawner'
import { readSystemBootId } from '../system/system-boot'
import { createDaemonFileLog, createNoopDaemonFileLog } from './observability/daemon-file-log'
import { detectOwnCgroupScopeUnit, ownFreshDaemonScope } from './process-scopes/daemon-cgroup-scope'
import { startDaemonScopeDeathWatch } from './process-scopes/daemon-scope-death-watch'
import { MacosLoginSessionDeathWatch } from './process-scopes/macos-login-session-death-watch'
import { PROTOCOL_VERSION } from './protocol/daemon-protocol-version'
import { uncaughtExceptionLogDetails } from './pty-subprocess/daemon-native-pty-exception'
import { DaemonRelayServer } from './server/daemon-relay-server'

function canHostProviderSpawn(): boolean {
  if (
    process.platform !== 'darwin' ||
    process.ppid !== 1 ||
    process.env.ORCA_PROVIDER_HOST !== '1'
  ) {
    return false
  }
  return process.execPath.endsWith('/Orca Agents.app/Contents/MacOS/Orca Agents')
}

export async function runRelayDaemonEntry(argv = process.argv.slice(2)): Promise<void> {
  withHostProcessBootstrap('daemon-relay-entry', (host) => {
    claimHostMallocTunables(host)
    dropInheritedOrcaIdentityEnv(host)
  })
  process.stderr.on('error', () => {})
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
  } = parseArgs(argv)
  const startedAtMs = Date.now() - process.uptime() * 1000
  void leaseAppImageGenerationForCurrentProcess()
  // The boot id lets a later boot read this record as gone even when another process reuses its pid.
  const [readyIdentity, bootId] = await Promise.all([
    readCurrentDaemonReadyIdentity(startedAtMs),
    readSystemBootId()
  ])
  const daemonLog = logFilePath ? createDaemonFileLog(logFilePath) : createNoopDaemonFileLog()
  daemonLog.log('startup', { protocolVersion: PROTOCOL_VERSION, socketPath, mode: 'relay-only' })
  process.once('exit', () => daemonLog.close())

  const daemonScope = ownFreshDaemonScope(freshDaemonScope === true, launchNonce)
  startDaemonScopeDeathWatch({
    daemonScope,
    log: (event, details) => daemonLog.log(event, details)
  })

  process.on('uncaughtException', (err) => {
    daemonLog.log('uncaught-exception-fatal', uncaughtExceptionLogDetails(err))
    // Rethrowing from this handler skips 'exit' listeners.
    daemonLog.close()
    console.error('[daemon-relay] Uncaught exception (fatal):', err)
    throw err
  })

  let server: DaemonRelayServer | null = null
  let deathWatch: MacosLoginSessionDeathWatch | null = null
  let shuttingDown = false
  const shutdownDeadline = createDaemonShutdownDeadline(daemonLog, () => null)
  const beginShutdown = (): void => {
    shuttingDown = true
    shutdownDeadline.start()
    deathWatch?.stop()
  }

  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) {
      return
    }
    beginShutdown()
    daemonLog.log('shutdown', { reason })
    try {
      if (server) {
        await server.shutdown()
        server = null
      }
    } catch (error) {
      daemonLog.log('shutdown-error', {
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      shutdownDeadline.cancel()
      process.exit(0)
    }
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGINT', () => void shutdown('SIGINT'))

  deathWatch =
    loginSessionWatch && process.platform === 'darwin'
      ? new MacosLoginSessionDeathWatch({
          probeLoginSession: probeMacosLoginSessionAlive,
          readResolverHealth: readCurrentProcessMacSystemResolverHealth,
          log: daemonLog,
          onRetire: (details) => {
            shuttingDown = true
            daemonLog.log('login-session-dead-retire', details)
            process.exit(1)
          }
        })
      : null

  server = new DaemonRelayServer({
    socketPath,
    tokenPath,
    providerSpawn: canHostProviderSpawn(),
    ...(pidPath ? { pidPath } : {}),
    ...(launchNonce ? { launchNonce } : {}),
    ...(pidPath ? { startedAtMs } : {}),
    ...(entryPath ? { entryPath } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(spawnerExecPath ? { spawnerExecPath } : {}),
    ...(pidPath && launchNonce
      ? {
          publishEndpointOwnership: () =>
            publishDaemonPidFile(pidPath, {
              ...readyIdentity,
              ...(bootId ? { bootId } : {}),
              ...(entryPath ? { entryPath } : {}),
              ...(appVersion ? { appVersion } : {}),
              ...(spawnerExecPath ? { spawnerExecPath } : {}),
              cgroupUnit: detectOwnCgroupScopeUnit(),
              launchNonce
            })
        }
      : {}),
    log: daemonLog,
    ...(deathWatch ? { onAuthenticatedClientPair: () => deathWatch.notifyClientActivity() } : {}),
    onIdleShutdown: () => {
      shutdownDeadline.cancel()
      deathWatch?.stop()
      shuttingDown = true
      daemonLog.log('shutdown', { reason: 'idle' })
      process.exit(0)
    },
    onRpcShutdown: () => {
      shutdownDeadline.cancel()
      process.exit(0)
    },
    onShutdownRequested: beginShutdown
  })

  await server.start()
  deathWatch?.start()

  reportDaemonReady(readyIdentity, daemonLog)
}

// Tests and build-orcad.mjs load checks import this module without starting a daemon.
const isDirectExecution =
  !process.env.VITEST &&
  !process.env.ORCA_DAEMON_ENTRY_LOAD_CHECK &&
  process.env.ORCA_RELAY_ENTRY_NO_AUTOSTART !== '1'
if (isDirectExecution) {
  runRelayDaemonEntry().catch((error: unknown) => {
    if (error instanceof DaemonEndpointUnavailableError && error.reason === 'occupied') {
      process.exit(DAEMON_EXIT_ENDPOINT_OCCUPIED)
    }
    console.error('[daemon-relay] Fatal startup error:', error)
    process.exit(1)
  })
}
