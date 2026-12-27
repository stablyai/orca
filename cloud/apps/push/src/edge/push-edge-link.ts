import {
  EdgeHostAnswerSchema,
  EdgeReceiptAnswerSchema,
  type EdgeDevice,
  type EdgeReceiptQuery
} from '@orca-cloud/push-contract/edge-link-messages'
import {
  deriveEdgeLinkKeys,
  isEdgeSessionToken,
  mintEdgeSessionToken,
  readEdgeSessionToken,
  type EdgeSession
} from '@orca-cloud/push-contract/edge-session-token'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import { timingSafeEqual } from 'node:crypto'
import type { PushEdgeConfig } from '../config.js'
import type { IssuedPushSession } from '../host-auth/host-session-store.js'

const OFFER_TIMEOUT_MS = 2000
const DEVICE_TIMEOUT_MS = 5000
const RECEIPT_TIMEOUT_MS = 2000
// After a failed offer, hosts keep to this gateway without waiting on the edge again for a while.
const OFFER_PAUSE_MS = 10_000

// The gateway's side of the push edge, which takes over sending for the hosts it accepts. Sign-in and
// phone registration stay here, and so does every host the edge refuses or cannot answer for.
export class PushEdgeLink {
  private readonly keys: ReturnType<typeof deriveEdgeLinkKeys>
  private pausedUntil = 0

  constructor(
    private readonly config: PushEdgeConfig,
    private readonly options: {
      now?: () => number
      fetchImpl?: typeof fetch
      onUnavailable?: () => void
    } = {}
  ) {
    this.keys = deriveEdgeLinkKeys(config.secret)
    // Every use awaits it and reports a failure; this only stops an unhandled rejection.
    this.keys.catch(() => {})
  }

  private get now(): number {
    return (this.options.now ?? Date.now)()
  }

  // A session for the edge, or null for this gateway to serve the host itself.
  async openSession(
    hostFingerprint: string,
    readDevices: () => Promise<EdgeDevice[]>
  ): Promise<IssuedPushSession | null> {
    if (this.now < this.pausedUntil) {
      return null
    }
    try {
      const offer = { hostFingerprint, devices: await readDevices() }
      const answer = EdgeHostAnswerSchema.parse(
        await this.post('/internal/hosts/offer', offer, OFFER_TIMEOUT_MS)
      )
      if (!answer.accepted) {
        return null
      }
      // Whole seconds: that is all the token carries.
      const expiresAt = Math.floor((this.now + PUSH_LIMITS.sessionTtlMs) / 1000) * 1000
      const { session } = await this.keys
      const sessionToken = await mintEdgeSessionToken(session, hostFingerprint, expiresAt)
      return { sessionToken, expiresAt, hostFingerprint }
    } catch {
      this.pausedUntil = this.now + OFFER_PAUSE_MS
      this.options.onUnavailable?.()
      return null
    }
  }

  // Null when the bearer is not an edge session, so the caller looks it up as one of its own.
  async readSession(bearer: string): Promise<EdgeSession | null> {
    if (!isEdgeSessionToken(bearer)) {
      return null
    }
    const session = await readEdgeSessionToken((await this.keys).session, bearer, this.now)
    // One stored token in 16 million starts with the marker by chance.
    return !session.ok && session.reason === 'unknown_session' ? null : session
  }

  async putDevice(hostFingerprint: string, device: EdgeDevice): Promise<void> {
    await this.post('/internal/devices/put', { hostFingerprint, device }, DEVICE_TIMEOUT_MS)
  }

  async deleteDevice(hostFingerprint: string, registrationId: string): Promise<void> {
    const body = { hostFingerprint, registrationId }
    await this.post('/internal/devices/delete', body, DEVICE_TIMEOUT_MS)
  }

  async covers(query: EdgeReceiptQuery): Promise<boolean> {
    const answer = await this.post('/internal/receipts/covers', query, RECEIPT_TIMEOUT_MS)
    return EdgeReceiptAnswerSchema.parse(answer).covered
  }

  // Whether a request to this gateway's internal routes came from the edge.
  async authorizes(header: string | undefined): Promise<boolean> {
    const expected = Buffer.from(`Bearer ${(await this.keys).internalBearer}`)
    const given = Buffer.from(header ?? '')
    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  private async post(path: string, body: unknown, timeoutMs: number): Promise<unknown> {
    const { internalBearer } = await this.keys
    const response = await (this.options.fetchImpl ?? fetch)(`${this.config.origin}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${internalBearer}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('push_edge_refused')
    }
    return await response.json()
  }
}
