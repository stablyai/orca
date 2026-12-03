import '../memory/host-malloc-tunables-claim'
import '../ipc/pty/host-env/inherited-orca-identity-claim'
import { leaseAppImageGenerationForCurrentProcess } from '../cli/appimage/appimage-generation-lease'
import { readCurrentProcessMacSystemResolverHealth } from '../network/macos-system-resolver-health'
import { probeMacosLoginSessionAlive } from '../providers/shell-launch/macos/tcc-login-shell'
import { setDaemonProcessName } from './daemon-process-name'
import { readCurrentDaemonReadyIdentity } from './endpoint/identity/daemon-ready-identity'
import {
  DAEMON_EXIT_ENDPOINT_OCCUPIED,
  DaemonEndpointUnavailableError
} from './endpoint/publication/daemon-endpoint-ownership'
import { parseArgs } from './launch/daemon-command-arguments'
import { publishDaemonPidFile } from './launch/daemon-spawner'
import { createDaemonFileLog, createNoopDaemonFileLog } from './observability/daemon-file-log'
import { detectOwnCgroupScopeUnit, ownFreshDaemonScope } from './process-scopes/daemon-cgroup-scope'
import { startDaemonScopeDeathWatch } from './process-scopes/daemon-scope-death-watch'
import { MacosLoginSessionDeathWatch } from './process-scopes/macos-login-session-death-watch'
import { PROTOCOL_VERSION } from './protocol/daemon-protocol-version'
import { DaemonRelayServer } from './server/daemon-relay-server'

function canHostProviderSpawn(): boolean {
  if (
    process.platform !== 'darwin' ||
    process.ppid !== 1 ||
    process.env.ORCA_PROVIDER_HOST !== '1'
  ) {
    return false
  }
  return /\/(?:Orca Agents|Orca Terminal Host)\.app\/Contents\/MacOS\/(?:Orca Agents|orca-terminal-host)$/.test(
    process.execPath
  )
}

export async function runRelayDaemonEntry(argv = process.argv.slice(2)): Promise<void> {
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
  const readyIdentity = await readCurrentDaemonReadyIdentity(startedAtMs)
  const daemonLog = logFilePath ? createDaemonFileLog(logFilePath) : createNoopDaemonFileLog()
  daemonLog.log('startup', { protocolVersion: PROTOCOL_VERSION, socketPath, mode: 'relay-only' })
  process.once('exit', () => daemonLog.close())

  const daemonScope = ownFreshDaemonScope(freshDaemonScope === true, launchNonce)
  startDaemonScopeDeathWatch({
    daemonScope,
    log: (event, details) => daemonLog.log(event, details)
  })

  let server: DaemonRelayServer | null = null
  let deathWatch: MacosLoginSessionDeathWatch | null = null
  let shuttingDown = false

  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) {
      return
    }
    shuttingDown = true
    deathWatch?.stop()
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
      process.exit(0)
    },
    onRpcShutdown: () => {
      process.exit(0)
    },
    onShutdownRequested: () => {
      shuttingDown = true
      deathWatch?.stop()
    }
  })

  await server.start()
  deathWatch?.start()

  if (process.send) {
    process.send({ type: 'ready', ...readyIdentity })
  }
  daemonLog.log('ready')
}

if (process.env.ORCA_RELAY_ENTRY_NO_AUTOSTART !== '1') {
  runRelayDaemonEntry().catch((error: unknown) => {
    if (error instanceof DaemonEndpointUnavailableError && error.reason === 'occupied') {
      process.exit(DAEMON_EXIT_ENDPOINT_OCCUPIED)
    }
    console.error('[daemon-relay] Fatal startup error:', error)
    process.exit(1)
  })
}
