import { dirname } from 'node:path'
import { bootstrapHostProcess } from '../pty/host-env/host-process-bootstrap'
import { leaseAppImageGenerationForCurrentProcess } from '../cli/appimage/appimage-generation-lease'
import { readCurrentProcessMacSystemResolverHealth } from './health/macos-system-resolver-health'
import { probeMacosLoginSessionAlive } from '../providers/shell-launch/macos/tcc-login-shell'
import { setDaemonProcessName } from './daemon-process-name'
import {
  readCurrentDaemonReadyIdentity,
  reportDaemonReady
} from './endpoint/identity/daemon-ready-identity'
import {
  daemonEndpointUnavailableExitCode,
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
import { recoverOrphanedProviderRelaysOnStartup } from './provider-relay/provider-relay-directory'
import { errorMessage } from '#shared/errors/error-message'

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
  bootstrapHostProcess('daemon-relay-entry')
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
  if (daemonScope) {
    const [
      { initializeTerminalScopes, wrapProviderOwnerInTerminalScope },
      { installProviderOwnerScope }
    ] = await Promise.all([
      import('./process-scopes/terminal-scopes-runtime'),
      import('../provider-process/provider-process-spawn')
    ])
    initializeTerminalScopes(daemonScope, (event, details) => daemonLog.log(event, details))
    installProviderOwnerScope(wrapProviderOwnerInTerminalScope)
  }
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
        message: errorMessage(error)
      })
    } finally {
      shutdownDeadline.finish()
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
      deathWatch?.stop()
      shuttingDown = true
      daemonLog.log('shutdown', { reason: 'idle' })
      shutdownDeadline.finish()
    },
    onRpcShutdown: () => {
      shutdownDeadline.finish()
    },
    onShutdownRequested: beginShutdown
  })

  await server.start()
  shutdownDeadline.exitIfStarted()
  deathWatch?.start()

  reportDaemonReady(readyIdentity, daemonLog)
  void recoverOrphanedProviderRelaysOnStartup(dirname(tokenPath), bootId, (event, details) =>
    daemonLog.log(event, details)
  )
}

// Tests and build-orcad.mjs load checks import this module without starting a daemon.
const isDirectExecution =
  !process.env.VITEST &&
  !process.env.ORCA_DAEMON_ENTRY_LOAD_CHECK &&
  process.env.ORCA_RELAY_ENTRY_NO_AUTOSTART !== '1'
if (isDirectExecution) {
  runRelayDaemonEntry().catch((error: unknown) => {
    if (error instanceof DaemonEndpointUnavailableError) {
      process.send?.({ type: 'endpoint-unavailable', reason: error.reason })
      process.exit(daemonEndpointUnavailableExitCode(error.reason))
    }
    console.error('[daemon-relay] Fatal startup error:', error)
    process.exit(1)
  })
}
