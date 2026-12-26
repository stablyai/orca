import { isUnknownRequestTypeError } from '../../endpoint/identity/daemon-endpoint-errors'
import { GET_SIZE_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { ListSessionsResult } from '../../protocol/daemon-rpc-contract'
import { readDaemonSessionListing } from '../routing/daemon-unlisted-session'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { readDaemonAppliedPtySize, type DaemonAppliedPtySize } from './daemon-pty-applied-size'

const LIVENESS_PROBE_TIMEOUT_MS = 2_000

type SessionProbesParts = {
  client: DaemonClient
  /** A host proven gone runs no session, so restores route to the current daemon. */
  isHostProvenGone: () => boolean
}

/** Asks the daemon whether a session lives, and at what size. */
export class DaemonPtySessionProbes {
  private getSizeUnsupported = false

  constructor(private readonly parts: SessionProbesParts) {}

  get canGetSize(): boolean {
    return (
      !this.getSizeUnsupported && this.parts.client.protocolVersion >= GET_SIZE_PROTOCOL_VERSION
    )
  }

  /** A replacement daemon may support what the last one refused. */
  forgetRejections(): void {
    this.getSizeUnsupported = false
  }

  async probePtyLiveness(id: string): Promise<boolean | null> {
    if (this.parts.isHostProvenGone()) {
      return false
    }
    try {
      if (this.canGetSize) {
        try {
          const result = await this.parts.client.request<{
            size: { cols: number; rows: number } | null
          }>('getSize', { sessionId: id }, LIVENESS_PROBE_TIMEOUT_MS)
          return result.size !== null
        } catch (error) {
          // getSize shipped without a protocol bump; remember rejection instead of trusting the version alone.
          if (!isUnknownRequestTypeError(error)) {
            throw error
          }
          this.getSizeUnsupported = true
        }
      }
      // Legacy listSessions can prove absence; request it directly to avoid publishing inventory audit observations.
      const { sessions } = await this.parts.client.request<ListSessionsResult>(
        'listSessions',
        undefined,
        LIVENESS_PROBE_TIMEOUT_MS
      )
      return sessions.some((session) => session.sessionId === id && session.isAlive)
    } catch {
      return null
    }
  }

  /** Whether this daemon lists the session at all, alive or not; null when it can't answer. */
  listsSession(id: string): Promise<boolean | null> {
    return this.parts.isHostProvenGone()
      ? Promise.resolve(false)
      : readDaemonSessionListing(this.parts.client, id, LIVENESS_PROBE_TIMEOUT_MS)
  }

  // Resize notifications can be dropped; report applied dimensions so the renderer can repair drift.
  async getAppliedSize(id: string): Promise<{ cols: number; rows: number } | null> {
    return await this.readAppliedSize(id, 'suppress')
  }

  async readAppliedSize(
    id: string,
    failureMode: 'preserve' | 'suppress'
  ): Promise<DaemonAppliedPtySize | null> {
    return await readDaemonAppliedPtySize({
      client: this.parts.client,
      protocolVersion: this.parts.client.protocolVersion,
      sessionId: id,
      failureMode,
      getSizeUnsupported: this.getSizeUnsupported,
      markGetSizeUnsupported: () => {
        this.getSizeUnsupported = true
      }
    })
  }
}
