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
    // Older incumbents ignore the flag and omit `retiring`; they take the stepwise path below.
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
      // Drain sessions admitted since the last export before asking again. Once sessions moved,
      // a retry must never fail the retire pre-census, or they would strand on the staged daemon.
      const more = await exportOnce(false)
      exportedCount += more?.exported ?? 0
    }
    if (!retiring) {
      if (exportedCount > 0) {
        // Sessions already moved to staged and repeated re-export+retire attempts were refused.
        // Force-retire the incumbent without killing sessions so rebindEndpoint never strands
        // transferred PTYs on the staging socket; anything admitted in the final race window is
        // lost, which the pre-export admission fence makes vanishingly rare.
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

    // Wait for the retiring incumbent to close its listener before rebinding the canonical path;
    // be more patient once sessions are aboard, since giving up would strand them on the
    // staging socket.
    const rebindDeadline = Date.now() + (exportedCount > 0 ? 15_000 : 5_000)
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
      shutdown: staged.shutdown,
      ownsTransferredSessions: exportedCount > 0
    }
  } catch (error) {
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: 'fallback_node',
      reason: 'handover_failed'
    })
    incumbent.disconnect()
    // A failed or lost exportSessions reply proves nothing about what the staged daemon adopted.
    // Let the staged daemon decide atomically: shutdownIfIdle retires it only when it owns no
    // sessions. A mid-transfer retirement is safe — the sender only drops its sessions after the
    // staged daemon acknowledges the complete batch.
    let stagedIdle = !exportDispatched
    if (!stagedIdle && exportedCount === 0) {
      const probe = await staged.client
        .request<{ retiring?: boolean }>('shutdownIfIdle', undefined, 3_000)
        .catch(() => null)
      stagedIdle = probe?.retiring === true
    }
    staged.client.disconnect()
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
    } else {
      // The staged daemon owns (or may own) transferred PTYs — never kill it.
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
