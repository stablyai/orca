import type {
  OrcadHealth,
  PairingOfferUnavailableReason
} from '../../shared/remote-runtime/orcad-distribution/orcad-health-types'
import { WSL_PROJECTS_NEED_APP_CODE } from '#shared/remote-runtime/protocol/runtime-capability-degradation'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { describePtyProcessCeiling } from '../../shared/terminal/pty/native-process/pty-process-ceiling-state'

export type ServePairingUnavailableReason = PairingOfferUnavailableReason | 'disabled_by_operator'

export type ServePairingReadiness =
  | {
      available: true
      url: string
      endpoint: string
      deviceId: string
      webClientUrl: string | null
      scope: 'runtime' | 'mobile'
      qr: string | null
    }
  | {
      available: false
      reason: ServePairingUnavailableReason
      guidance: string
    }

export type ServeReadiness = {
  runtimeId: string
  boundEndpoint: string | null
  advertisedEndpoint: string | null
  managedWslCliReconciliation: 'pending' | 'settled' | 'failed'
  pairing: ServePairingReadiness
  /** Optional for older/Electron hosts: absence means unreported, never healthy. Carries build identity, Node ABI and terminal-daemon self-test. */
  health?: OrcadHealth
  /** What this server can't do for the profile's projects, one sentence each. */
  notices?: string[]
}

/** Only what the person starting the server must act on; `orca status` lists every degradation. */
export function serveNotices(status: Pick<RuntimeStatus, 'degradations'>): string[] {
  return (status.degradations ?? [])
    .filter(({ code }) => code === WSL_PROJECTS_NEED_APP_CODE)
    .map(({ message }) => message)
}

export type ServeReadinessOutput =
  | { mode: 'human' | 'json' }
  | { mode: 'recipe-json'; projectRoot: string }

type ReadinessWrite = (output: string) => Promise<void>

export class ServeReadinessPublisher {
  private state: 'pending' | 'publishing' | 'published' | 'failed' = 'pending'

  constructor(private readonly write: ReadinessWrite = writeStdout) {}

  async publish(readiness: ServeReadiness, output: ServeReadinessOutput): Promise<void> {
    if (this.state !== 'pending') {
      throw new Error(`Serve readiness publication already ${this.state}`)
    }
    this.state = 'publishing'
    try {
      await this.write(`${renderServeReadiness(readiness, output)}\n`)
      this.state = 'published'
    } catch (error) {
      this.state = 'failed'
      throw error
    }
  }
}

export function renderServeReadiness(
  readiness: ServeReadiness,
  output: ServeReadinessOutput
): string {
  if (output.mode === 'recipe-json') {
    if (!readiness.pairing.available) {
      throw new Error(
        `Recipe JSON output requires runtime pairing: ${readiness.pairing.reason}. ${readiness.pairing.guidance}`
      )
    }
    return JSON.stringify({
      schemaVersion: 1,
      pairingCode: readiness.pairing.url,
      projectRoot: output.projectRoot
    })
  }
  if (output.mode === 'json') {
    return JSON.stringify({
      type: 'orca_server_ready',
      schemaVersion: 1,
      runtimeId: readiness.runtimeId,
      endpoint: readiness.boundEndpoint,
      boundEndpoint: readiness.boundEndpoint,
      advertisedEndpoint: readiness.advertisedEndpoint,
      managedWslCliReconciliation: readiness.managedWslCliReconciliation,
      pairing: readiness.pairing,
      ...(readiness.health ? { health: readiness.health } : {}),
      ...(readiness.notices?.length ? { notices: readiness.notices } : {})
    })
  }
  return renderHumanReadiness(readiness)
}

function renderHumanReadiness(readiness: ServeReadiness): string {
  const lines = [
    'Orca server ready',
    `Bound endpoint: ${readiness.boundEndpoint ?? 'websocket unavailable'}`,
    `Advertised endpoint: ${readiness.advertisedEndpoint ?? 'unavailable'}`
  ]
  if (readiness.health) {
    const daemon = readiness.health.terminalDaemon
    lines.push(
      `Build: ${readiness.health.buildVersion} (${readiness.health.buildHash}), Node ` +
        `${readiness.health.nodeVersion} ABI ${readiness.health.nodeAbi}`
    )
    lines.push(
      `Terminal daemon: ${daemon.state} — PTY self-test ${daemon.selfTest.ok ? 'passed' : 'FAILED'}` +
        ` (${daemon.selfTest.coverage}: ${daemon.selfTest.verdict})` +
        `; terminals survive an orcad restart: ${daemon.ownsFreshSessions ? 'yes' : 'NO'}`
    )
    if (daemon.processCeiling !== undefined) {
      lines.push(`Terminal process ceiling: ${describePtyProcessCeiling(daemon.processCeiling)}`)
    }
  }
  if (readiness.pairing.available) {
    if (readiness.pairing.webClientUrl) {
      lines.push(`Web client URL: ${readiness.pairing.webClientUrl}`)
    }
    if (readiness.pairing.scope === 'mobile' && readiness.pairing.qr) {
      lines.push(`Mobile pairing QR:\n${readiness.pairing.qr}`)
    }
    lines.push(`Pairing URL: ${readiness.pairing.url}`)
  } else {
    lines.push(`Pairing unavailable: ${readiness.pairing.reason}`)
    lines.push(`Pairing guidance: ${readiness.pairing.guidance}`)
  }
  lines.push(...(readiness.notices ?? []).map((notice) => `Note: ${notice}`))
  return lines.join('\n')
}

function writeStdout(output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(output, (error) => {
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    })
  })
}
