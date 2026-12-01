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
  let rebound = false
  const incumbent = new DaemonClient({
    socketPath: params.socketPath,
    tokenPath: params.tokenPath
  })
  try {
    const stagingToken = (await readFile(stagingTokenPath, 'utf8')).trim()
    await incumbent.ensureConnectedWithin(3_000)
    const exportRes = await incumbent.request<{ exported: number; sessionIds: string[] }>(
      'exportSessions',
      {
        targetSocketPath: stagingSocket,
        targetToken: stagingToken,
        senderBinPath: binPath
      }
    )
    exportedCount = exportRes?.exported ?? 0
    const retireRes = await incumbent.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
    if (retireRes?.retiring !== true) {
      if (exportedCount > 0) {
        // Sessions already moved to staged; force-retire the now-empty incumbent without killing
        // sessions so rebindEndpoint never strands transferred PTYs on the staging socket.
        await incumbent.request('shutdown', { killSessions: false })
      } else {
        incumbent.disconnect()
        throw new Error('Incumbent daemon did not retire cleanly after exportSessions')
      }
    }
    incumbent.disconnect()

    // Wait briefly for the retiring incumbent to close its listener before rebinding canonical path.
    const rebindDeadline = Date.now() + 5_000
    while (Date.now() < rebindDeadline) {
      try {
        await staged.client.request('rebindEndpoint', {
          socketPath: params.socketPath,
          tokenPath: params.tokenPath,
          pidPath: params.pidPath
        })
        rebound = true
        break
      } catch {
        await new Promise((r) => setTimeout(r, 40))
      }
    }
    if (!rebound) {
      throw new Error('Timed out rebinding canonical daemon socket after live handover')
    }
    await cleanupStagingFiles()
    // Reconnect a fresh client to the canonical endpoint so the returned client owns canonical paths.
    staged.client.disconnect()
    const canonicalClient = new DaemonClient({
      socketPath: params.socketPath,
      tokenPath: params.tokenPath
    })
    await canonicalClient.ensureConnectedWithin(3_000)
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: 'handover_succeeded',
      reason: 'ok'
    })
    return {
      child: staged.child,
      client: canonicalClient,
      ownsTransferredSessions: exportedCount > 0
    }
  } catch (error) {
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: 'fallback_node',
      reason: 'handover_failed'
    })
    incumbent.disconnect()
    staged.client.disconnect()
    if (exportedCount === 0) {
      console.warn(
        '[daemon] live PTY handover to orca-terminal-host failed; preserving incumbent:',
        error
      )
      await terminateLaunchedDaemonChild(staged.child)
      await cleanupStagingFiles()
    } else {
      // Once sessions were transferred, staged.child is their sole PTY owner — never kill it.
      console.error(
        '[daemon] live PTY handover failed after transferring sessions; keeping staged Rust daemon alive:',
        error
      )
      if (rebound) {
        await cleanupStagingFiles()
      }
    }
    return null
  }
}
