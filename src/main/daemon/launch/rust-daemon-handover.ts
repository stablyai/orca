import { randomBytes } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readDaemonPidRecordAsync } from '../endpoint/identity/daemon-endpoint-incarnation'
import { DaemonClient } from '../transport/client/daemon-client'
import { trackRustNativeDaemonLaunch } from '../../telemetry/rust-native-daemon-telemetry'
import { terminateLaunchedDaemonChild } from './daemon-launched-child'
import {
  tryLaunchRustDaemon,
  type RustDaemonLaunchParams,
  type RustDaemonLaunchResult
} from './rust-daemon-launch'

async function rebindAndConnectCanonical(
  stagedClient: DaemonClient,
  params: RustDaemonLaunchParams,
  cleanupStagingFiles: () => Promise<void>,
  deadlineMs: number
): Promise<DaemonClient> {
  let rebound = false
  while (Date.now() < deadlineMs) {
    const remainingMs = deadlineMs - Date.now()
    if (remainingMs <= 0) {
      break
    }
    try {
      await stagedClient.request(
        'rebindEndpoint',
        {
          socketPath: params.socketPath,
          tokenPath: params.tokenPath,
          pidPath: params.pidPath
        },
        Math.max(1_000, Math.min(5_000, remainingMs))
      )
      rebound = true
      break
    } catch {
      await new Promise((r) => setTimeout(r, 40))
    }
  }
  if (!rebound) {
    throw new Error('Timed out rebinding canonical daemon socket after live handover')
  }
  const canonicalClient = new DaemonClient({
    socketPath: params.socketPath,
    tokenPath: params.tokenPath
  })
  try {
    await canonicalClient.ensureConnectedWithin(3_000)
  } catch (connectError) {
    canonicalClient.disconnect()
    throw connectError
  }
  await cleanupStagingFiles()
  stagedClient.disconnect()
  return canonicalClient
}

/**
 * Moves all live Unix PTYs from an incumbent daemon (Node or older Rust) into a fresh
 * `orca-terminal-host` via SCM_RIGHTS without killing any running shells, then atomically
 * rebinds the canonical daemon endpoint. Returns null if handover cannot complete safely.
 */
export async function tryLiveHandoverToRustDaemon(
  params: RustDaemonLaunchParams,
  binPath: string,
  beforeHandover?: () => void
): Promise<RustDaemonLaunchResult | null> {
  if (process.platform === 'win32') {
    return null
  }
  const existingEntry = (await readDaemonPidRecordAsync(params.pidPath))?.entryPath
  if (!existingEntry || existingEntry === binPath) {
    return null
  }
  beforeHandover?.()
  const shortId = randomBytes(4).toString('hex')
  const sockDir = dirname(params.socketPath)
  const stagingSocket = join(sockDir, `.ho-${shortId}.sock`)
  const stagingTokenPath = join(sockDir, `.ho-${shortId}.tok`)
  const cleanupStagingFiles = async (): Promise<void> => {
    await rm(stagingSocket, { force: true }).catch(() => {})
    await rm(stagingTokenPath, { force: true }).catch(() => {})
  }

  const staged = await tryLaunchRustDaemon(
    {
      ...params,
      socketPath: stagingSocket,
      tokenPath: stagingTokenPath,
      // Omit pidPath during staging; rebindEndpoint writes the canonical PID record atomically.
      pidPath: ''
    },
    binPath
  )
  if (!staged) {
    await cleanupStagingFiles()
    return null
  }

  let exportedCount = 0
  let exportDispatched = false
  let rebound = false
  const incumbent = new DaemonClient({
    socketPath: params.socketPath,
    tokenPath: params.tokenPath
  })
  try {
    const stagingToken = (await readFile(stagingTokenPath, 'utf8')).trim()
    await incumbent.ensureConnectedWithin(3_000)
    // `retire: true` asks the incumbent to refuse up front while relays, other clients, or
    // in-flight spawns are live, and to retire atomically once every session is exported.
    const exportOnce = async (
      retire: boolean
    ): Promise<{ exported: number; retiring?: boolean } | null> => {
      exportDispatched = true
      return incumbent.request<{ exported: number; sessionIds: string[]; retiring?: boolean }>(
        'exportSessions',
        {
          targetSocketPath: stagingSocket,
          targetToken: stagingToken,
          senderBinPath: binPath,
          ...(retire ? { retire: true } : {})
        }
      )
    }
    const exportRes = await exportOnce(true)
    exportedCount = exportRes?.exported ?? 0
    let retiring = exportRes?.retiring === true
    for (let attempt = 0; !retiring && attempt < 3; attempt++) {
      retiring =
        (await incumbent.request<{ retiring?: boolean }>('shutdownIfIdle', undefined))?.retiring ===
        true
      if (retiring) {
        break
      }
      // Drain sessions admitted since the last export before asking again.
      const more = await exportOnce(false)
      exportedCount += more?.exported ?? 0
    }
    if (!retiring) {
      if (exportedCount > 0) {
        console.warn(
          '[daemon] incumbent refused to retire after session export; forcing retirement'
        )
        await incumbent.request('shutdown', { killSessions: false })
      } else {
        incumbent.disconnect()
        throw new Error('Incumbent daemon did not retire cleanly after exportSessions')
      }
    }
    incumbent.disconnect()

    const rebindDeadline = Date.now() + (exportedCount > 0 ? 15_000 : 5_000)
    const canonicalClient = await rebindAndConnectCanonical(
      staged.client,
      params,
      cleanupStagingFiles,
      rebindDeadline
    )
    rebound = true
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: 'handover_succeeded',
      reason: 'ok'
    })
    return {
      child: staged.child,
      client: canonicalClient,
      shutdown: staged.shutdown,
      ownsTransferredSessions: exportedCount > 0
    }
  } catch (error) {
    // Distinguish three states: proven idle, proven session owner, or ambiguous.
    // Never retire the incumbent without positive proof that the staged daemon adopted live sessions.
    let stagedIdle = !exportDispatched
    let stagedOwnsSessions = exportedCount > 0
    if (!stagedIdle && !stagedOwnsSessions) {
      const listRes = await staged.client
        .request<{ sessions?: { isAlive?: boolean }[] }>('listSessions', undefined, 3_000)
        .catch(() => null)
      if (listRes?.sessions?.some((session) => session.isAlive !== false)) {
        stagedOwnsSessions = true
      } else {
        const probe = await staged.client
          .request<{ retiring?: boolean }>('shutdownIfIdle', undefined, 3_000)
          .catch(() => null)
        stagedIdle = probe?.retiring === true
      }
    }

    // If the staged daemon positively owns adopted sessions (e.g. lost export ack or slow incumbent exit),
    // finish retiring the incumbent and rebind onto the canonical endpoint so PTYs are never stranded.
    if (stagedOwnsSessions && !rebound) {
      try {
        const retired = await incumbent
          .request<{ retiring?: boolean }>('shutdownIfIdle', undefined, 2_000)
          .catch(() => null)
        if (retired?.retiring !== true) {
          await incumbent.request('shutdown', { killSessions: false }, 2_000).catch(() => {})
        }
        incumbent.disconnect()
        const canonicalClient = await rebindAndConnectCanonical(
          staged.client,
          params,
          cleanupStagingFiles,
          Date.now() + 10_000
        )
        trackRustNativeDaemonLaunch({
          daemon: 'terminal_host',
          outcome: 'handover_succeeded',
          reason: 'ok'
        })
        return {
          child: staged.child,
          client: canonicalClient,
          shutdown: staged.shutdown,
          ownsTransferredSessions: true
        }
      } catch (recoveryError) {
        console.error(
          '[daemon] handover recovery rebind failed after session adoption; keeping staged Rust daemon alive:',
          recoveryError
        )
      }
    }

    incumbent.disconnect()
    staged.client.disconnect()
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: 'fallback_node',
      reason: 'handover_failed'
    })
    if (exportedCount === 0 && stagedIdle) {
      console.warn(
        '[daemon] live PTY handover to orca-terminal-host failed; preserving incumbent:',
        error
      )
      if (staged.shutdown) {
        await staged.shutdown()
      } else if (staged.child) {
        await terminateLaunchedDaemonChild(staged.child)
      }
      await cleanupStagingFiles()
    } else if (rebound) {
      await cleanupStagingFiles()
    }
    return null
  }
}
