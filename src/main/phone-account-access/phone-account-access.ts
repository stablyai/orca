// This computer, for phones signed in to the same Orca account: it registers with Orca Cloud, and
// answers a phone that asks to open it with a pairing code only that phone can read.
import * as z from 'zod'
import {
  computerOpenPath,
  ComputerRegisterSchema,
  THIS_COMPUTER_PATH,
  type ComputerOpenAnswer,
  type ComputerRegisterRequest,
  type PendingComputerOpen
} from '../../shared/connector-computer-contract'
import { sealComputerCode } from '../../shared/bots/bot-team-share-seal'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { ConnectorFailure } from '../connector-cloud/connector-cloud-request'
import type { InviteWakeEvent } from '../connector-cloud/connector-invite-wake'
import type { ConnectorRuntimeKind } from '../connector-cloud/connector-machine'
import {
  isTeamFeatureBlocked,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { isBackgroundRefreshSuspended, onSystemResume } from '../power/system-power-lifecycle'
import type { MobilePairingOffer } from '../runtime/rpc/server/runtime-rpc-pairing-types'
import { phoneOpenRefusal } from './phone-open-refusal'
import { phoneSignInOn } from './phone-sign-in-switch'

// Between registers, unless the wake offer names its own; a phone is let in only within ten minutes of one.
const REGISTER_INTERVAL_MS = 4 * 60_000
const RETRY_BASE_MS = 60_000
const RETRY_MAX_MS = 10 * 60_000
// An answer that didn't reach the cloud goes again while its request lives (two minutes).
const ANSWER_RETRY_MS = 10_000
// A reopened wake socket may have missed an ask; reconnect waves reopen thousands together.
const REOPENED_SPREAD_MS = 30_000

export type PhoneAccountAccessDeps = {
  cloud: Pick<ConnectorCloud, 'signedInAccount' | 'invites'>
  kind: ConnectorRuntimeKind
  /** Null until this computer has its pairing key. */
  computer: () => Pick<ComputerRegisterRequest, 'name' | 'platform' | 'publicKey'> | null
  onComputerReady: (listener: () => void) => () => void
  mintCode: (deviceName: string | undefined) => Promise<MobilePairingOffer | undefined>
  discardCode: (deviceId: string) => void
  random?: () => number
}

const relayBlocked = () => isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)

export class PhoneAccountAccess {
  private timer: ReturnType<typeof setTimeout> | null = null
  private dueAt = 0
  private running = false
  // Asked for while one ran: that answer may be older than what asked.
  private again = false
  private failures = 0
  // Orca Cloud has no such route: rolled back, or the switch is off there.
  private absent = false
  // The account and company rule being served; null while off or signed out.
  private serving: string | null = null
  // Answers until the cloud stops listing their request, so a lost one goes again unchanged.
  private readonly answers = new Map<string, ComputerOpenAnswer>()
  private stops: (() => void)[] = []

  constructor(private readonly deps: PhoneAccountAccessDeps) {}

  start(): void {
    if (this.deps.kind !== 'desktop' || this.stops.length > 0) {
      return
    }
    this.stops = [
      onTeamCapabilitiesInvalidated(() => this.changed()),
      this.deps.onComputerReady(() => this.schedule(0)),
      this.deps.cloud.invites.listen((event) => this.woke(event)),
      onSystemResume(() => {
        this.failures = 0
        this.schedule(0)
      })
    ]
    this.changed()
  }

  stop(): void {
    this.stops.splice(0).forEach((stop) => stop())
    this.serve(null)
  }

  private changed(): void {
    const account = phoneSignInOn() ? this.deps.cloud.signedInAccount() : null
    this.serve(account && JSON.stringify([account, relayBlocked()]))
  }

  private serve(next: string | null): void {
    if (next === this.serving) {
      return
    }
    this.serving = next
    this.answers.clear()
    this.failures = 0
    this.absent = false
    this.clearTimer()
    if (next === null) {
      this.deps.cloud.invites.releaseComputers()
    } else {
      this.schedule(0)
    }
  }

  private woke(event: InviteWakeEvent): void {
    if (event === 'closed' || this.absent) {
      return
    }
    if (event === 'opened') {
      this.schedule((this.deps.random ?? Math.random)() * REOPENED_SPREAD_MS)
    } else if (this.failures === 0) {
      this.schedule(0)
    }
  }

  private clearTimer(): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = null
  }

  /** Registers in `delayMs`, or sooner if already due sooner. */
  private schedule(delayMs: number): void {
    if (this.serving === null) {
      return
    }
    if (this.running) {
      this.again = true
      return
    }
    const dueAt = Date.now() + delayMs
    if (this.timer && this.dueAt <= dueAt) {
      return
    }
    this.clearTimer()
    this.dueAt = dueAt
    this.timer = setTimeout(() => void this.run(), delayMs)
    this.timer.unref?.()
  }

  private async run(): Promise<void> {
    this.timer = null
    // Waking schedules the next one.
    if (isBackgroundRefreshSuspended()) {
      return
    }
    this.running = true
    this.again = false
    const next = await this.register().catch((error: unknown) => {
      console.warn('[phone-access] could not answer a phone', error)
      return RETRY_MAX_MS
    })
    this.running = false
    // An outage waits its turn even if something asked meanwhile.
    this.schedule(this.again && this.failures === 0 ? 0 : next)
  }

  /** One register and the answers it asks for; how long until the next. */
  private async register(): Promise<number> {
    const { invites, signedInAccount } = this.deps.cloud
    const { serving } = this
    const computer = this.deps.computer()
    // Signing out, quitting or not ready yet: ask nothing.
    if (!computer || !signedInAccount()) {
      return REGISTER_INTERVAL_MS
    }
    const body: ComputerRegisterRequest = {
      v: 1,
      ...computer,
      ...(relayBlocked() ? { unavailable: 'company_rule' as const } : {})
    }
    const result = await invites.callComputers(THIS_COMPUTER_PATH, body, ComputerRegisterSchema)
    if (this.serving !== serving) {
      return 0
    }
    if (!result.ok) {
      return this.failed(result)
    }
    this.failures = 0
    this.absent = false
    const { openRequests, removedSessionIds, serverNow, wake } = result.value
    void invites.offerComputers(wake?.wakeUrl ?? null)
    let resendMs = 0
    for (const request of openRequests) {
      if (request.expiresAt > serverNow && this.serving === serving) {
        resendMs = Math.max(resendMs, await this.answer(request, removedSessionIds))
      }
    }
    const listed = new Set(openRequests.map((request) => request.requestId))
    for (const requestId of this.answers.keys()) {
      if (!listed.has(requestId)) {
        this.answers.delete(requestId)
      }
    }
    // Within a sixth either way, so computers that started together drift apart.
    const jitter = 1 + ((this.deps.random ?? Math.random)() * 2 - 1) / 6
    return resendMs || (wake?.safetyPollMs ?? REGISTER_INTERVAL_MS) * jitter
  }

  private failed(failure: ConnectorFailure): number {
    this.absent = failure.status === 404
    if (this.absent) {
      this.failures = 1
      this.deps.cloud.invites.releaseComputers()
      return RETRY_MAX_MS
    }
    const backoff = RETRY_BASE_MS * 2 ** this.failures++
    return Math.min(RETRY_MAX_MS, Math.max(backoff, failure.retryAfterMs ?? 0))
  }

  /** How soon the answer should go again; 0 once the cloud took or settled it. */
  private async answer(
    request: PendingComputerOpen,
    removedSessionIds: readonly string[]
  ): Promise<number> {
    const { cloud, kind, mintCode, discardCode } = this.deps
    const refusal = () =>
      phoneOpenRefusal({
        request,
        account: cloud.signedInAccount(),
        removedSessionIds,
        kind,
        relayBlocked: relayBlocked()
      })
    let reason = refusal()
    let answer = reason ? undefined : this.answers.get(request.requestId)
    if (!reason && !answer) {
      const { serving } = this
      const offer = await mintCode(request.deviceName)
      // Signed out, switched off or ruled out while the code was made.
      reason = refusal()
      if (offer?.available && (reason || this.serving !== serving)) {
        discardCode(offer.deviceId)
      }
      if (this.serving !== serving) {
        return 0
      }
      if (offer?.available && !reason) {
        answer = {
          v: 1,
          state: 'opened',
          sealedCode: sealComputerCode(NODE_PAIRED_E2EE_PRIMITIVES, {
            sealKey: request.sealKey,
            code: { v: 1, requestId: request.requestId, pairingUrl: offer.pairingUrl }
          })
        }
        this.answers.set(request.requestId, answer)
      }
    }
    const sent = await cloud.invites.callComputers(
      computerOpenPath(request.requestId),
      answer ?? { v: 1, state: 'refused', reason: reason ?? 'failed' },
      z.undefined()
    )
    const settled = sent.ok || (sent.status !== null && sent.status < 500 && sent.status !== 429)
    return settled ? 0 : Math.max(ANSWER_RETRY_MS, sent.retryAfterMs ?? 0)
  }
}
