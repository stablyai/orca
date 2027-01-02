// This computer, for phones signed in to the same Orca account: it registers with Orca Cloud, and
// answers a phone that asks to open it with a pairing code only that phone can read.
import * as z from 'zod'
import {
  computerOpenPath,
  ComputerRegisterSchema,
  THIS_COMPUTER_PATH,
  type ComputerRefusal,
  type ComputerRegisterRequest,
  type PendingComputerOpen
} from '#shared/connectors/connector-computer-contract'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { ConnectorFailure } from '../connector-cloud/connector-cloud-request'
import type { InviteWakeEvent } from '../connector-cloud/connector-invite-wake'
import type { ConnectorRuntimeKind } from '../connector-cloud/connector-machine'
import { connectorRetryDelayMs } from '../connector-cloud/connector-outbox'
import {
  isTeamFeatureBlocked,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { isBackgroundRefreshSuspended, onSystemResume } from '../power/system-power-lifecycle'
import type { MobilePairingOffer } from '../runtime/rpc/server/runtime-rpc-pairing-types'
import type { AccountPhone } from '../runtime/rpc/server/pairing/device-entry'
import type { SignedInPhones } from './signed-in-phones'
import type { TeammatePhones } from './teammate-phones'
import { phoneOpenRefusal } from './phone-open-refusal'
import { makePhoneCode, type MadeCode } from './phone-code'
import type { PhonePass, PhonePassVerifier } from './phone-pass-verifier'
import { phoneSignInOn } from './phone-sign-in-switch'

// Between registers, unless the wake offer names its own; a phone is let in only within ten minutes of one.
const REGISTER_INTERVAL_MS = 4 * 60_000
// The shared retry wait doubles from a second; six doublings in, it starts near a minute.
const RETRY_DOUBLINGS = 6
const RETRY_MAX_MS = 10 * 60_000
// An answer that didn't reach the cloud goes again while its request lives (two minutes).
const ANSWER_RETRY_MS = 10_000
// A reopened wake socket may have missed an ask; reconnect waves reopen thousands together.
const REOPENED_SPREAD_MS = 30_000
// A phone that may have got a code whose reply was lost has this long past its request to use it.
const UNKNOWN_CODE_GRACE_MS = 60_000

export type PhoneAccountAccessDeps = {
  cloud: Pick<ConnectorCloud, 'signedInAccount' | 'invites'>
  kind: ConnectorRuntimeKind
  /** Null until this computer has its pairing key. */
  computer: () => Pick<ComputerRegisterRequest, 'name' | 'platform' | 'publicKey'> | null
  onComputerReady: (listener: () => void) => () => void
  /** The sign-in service knows this computer's key, or could not be told now. Never rejects. */
  keyTold: () => Promise<unknown>
  passes: Pick<PhonePassVerifier, 'verify'>
  mintCode: (
    deviceName: string | undefined,
    pass: PhonePass
  ) => Promise<MobilePairingOffer | undefined>
  discardCode: (deviceId: string) => void
  /** Cuts off every phone opened by sign-in, until each shows its pass again. */
  endPhones: () => void
  phones: SignedInPhones
  teammates: TeammatePhones
  /** The account this computer is linked to, its session loaded or not; null once signed out. */
  linkedAccount: () => string | null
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
  // The account and company rule being served; null while off or signed out.
  private serving: string | null = null
  // Codes made, by request, until the cloud stops listing it: a lost answer goes again unchanged, and
  // a code no phone got is discarded.
  private readonly codes = new Map<string, MadeCode>()
  private stops: (() => void)[] = []

  constructor(private readonly deps: PhoneAccountAccessDeps) {}

  get phones(): SignedInPhones {
    return this.deps.phones
  }

  get teammates(): TeammatePhones {
    return this.deps.teammates
  }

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
    this.deps.phones.keepOnly(this.deps.linkedAccount())
    const account = phoneSignInOn() ? this.deps.cloud.signedInAccount() : null
    this.serve(account && JSON.stringify([account, relayBlocked()]))
  }

  private serve(next: string | null): void {
    if (next === this.serving) {
      return
    }
    if (this.serving !== null) {
      this.deps.endPhones()
    }
    this.serving = next
    for (const code of this.codes.values()) {
      this.discardUnused(code)
    }
    this.codes.clear()
    this.failures = 0
    this.clearTimer()
    if (next === null) {
      this.deps.cloud.invites.releaseComputers()
    } else {
      this.schedule(0)
    }
  }

  private woke(event: InviteWakeEvent): void {
    // After sleep the first try can beat the network, so a reopened socket excuses one failure. Past
    // that an outage waits its turn, however often the socket comes back.
    if (event === 'opened' && this.failures <= 1) {
      this.schedule((this.deps.random ?? Math.random)() * REOPENED_SPREAD_MS)
    } else if (event === 'shares-changed' && this.failures === 0) {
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
    // Not the wall clock, which steps. After sleep even this one can disagree with the timer, so now
    // always means now.
    const dueAt = performance.now() + delayMs
    if (this.timer && delayMs > 0 && this.dueAt <= dueAt) {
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
    await this.phones.load()
    const computer = this.deps.computer()
    // Signing out, quitting or not ready yet: ask nothing.
    if (!computer || !signedInAccount()) {
      return REGISTER_INTERVAL_MS
    }
    void this.phones.signOutRemoved()
    // First, as phones list only a computer whose key the sign-in service knows.
    await this.deps.keyTold()
    // A pairing reset meanwhile gave this computer another key.
    if (this.serving !== serving || this.deps.computer()?.publicKey !== computer.publicKey) {
      return 0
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
    const { openRequests, removedSessionIds, serverNow, wake } = result.value
    void invites.offerComputers(wake?.wakeUrl ?? null)
    this.phones.heard(removedSessionIds)
    this.teammates.heard(result.value.removedShareSessionIds)
    let resendMs = 0
    for (const request of openRequests) {
      if (request.expiresAt > serverNow && this.serving === serving) {
        resendMs = Math.max(resendMs, await this.answer(request))
      }
    }
    // Within a sixth either way, so computers that started together drift apart.
    const jitter = 1 + ((this.deps.random ?? Math.random)() * 2 - 1) / 6
    let nextMs = (wake?.safetyPollMs ?? REGISTER_INTERVAL_MS) * jitter
    const listed = new Set(openRequests.map((request) => request.requestId))
    for (const [requestId, code] of this.codes) {
      const graceMs =
        code.taken === 'unknown' ? code.expiresAt + UNKNOWN_CODE_GRACE_MS - serverNow : 0
      if (graceMs > 0) {
        nextMs = Math.min(nextMs, graceMs)
      } else if (!listed.has(requestId)) {
        this.discardUnused(code)
        this.codes.delete(requestId)
      }
    }
    return resendMs || nextMs
  }

  private failed(failure: ConnectorFailure): number {
    // No such route: rolled back, or the switch is off there. No reopened socket excuses that.
    if (failure.status === 404) {
      this.failures = 2
      this.deps.cloud.invites.releaseComputers()
      return RETRY_MAX_MS
    }
    const doublings = RETRY_DOUBLINGS + this.failures++
    return connectorRetryDelayMs(doublings, failure, this.deps.random ?? Math.random, RETRY_MAX_MS)
  }

  private discardUnused({ deviceId, taken }: MadeCode): void {
    if (taken !== true) {
      this.deps.discardCode(deviceId)
    }
  }

  /** What a connected phone's newer pass proves, or why it doesn't count. */
  async renew(phone: AccountPhone, token: string): Promise<PhonePass | string> {
    await this.deps.phones.load()
    const pass = await this.deps.passes.verify(token)
    if (typeof pass === 'string') {
      return pass
    }
    if (pass.sessionId !== phone.sessionId || pass.phoneKey !== phone.phoneKey) {
      return 'bad_pass'
    }
    return this.serving === null ? 'try_again' : (this.refusal(pass) ?? pass)
  }

  private refusal(phone: PhonePass): ComputerRefusal | null {
    // Making a code takes time too.
    if (phone.until <= Date.now()) {
      return 'pass_expired'
    }
    return phoneOpenRefusal({
      phone,
      account: this.deps.cloud.signedInAccount(),
      removedSessionIds: this.deps.phones.sessionIds(),
      kind: this.deps.kind,
      relayBlocked: relayBlocked()
    })
  }

  /** How soon the answer should go again; 0 once the cloud took or settled it. */
  private async answer(request: PendingComputerOpen): Promise<number> {
    const { cloud, discardCode, passes } = this.deps
    const { requestId } = request
    const { serving } = this
    const pass = await passes.verify(request.phonePass)
    if (this.serving !== serving) {
      return 0
    }
    if (pass === 'try_again') {
      return ANSWER_RETRY_MS
    }
    let code = this.codes.get(requestId) ?? null
    const refusal = () => {
      if (typeof pass === 'string') {
        return pass
      }
      return code && code.phoneKey !== pass.phoneKey ? 'bad_pass' : this.refusal(pass)
    }
    let reason = refusal()
    if (!reason && !code && typeof pass !== 'string') {
      code = await makePhoneCode(this.deps, request, pass)
      // Signed out, switched off or ruled out while the code was made.
      reason = refusal()
      if (this.serving !== serving) {
        if (code) {
          discardCode(code.deviceId)
        }
        return 0
      }
      if (code) {
        this.codes.set(requestId, code)
      }
    }
    if (reason && code) {
      discardCode(code.deviceId)
      this.codes.delete(requestId)
      code = null
    }
    const sent = await cloud.invites.callComputers(
      computerOpenPath(requestId),
      code?.answer ?? { v: 1, state: 'refused', reason: reason ?? 'failed' },
      z.undefined()
    )
    if (sent.ok) {
      if (code) {
        code.taken = true
      }
      return 0
    }
    const lost = sent.status === null || sent.status >= 500
    if (lost || sent.status === 429) {
      if (code && lost && code.taken === false) {
        code.taken = 'unknown'
      }
      return Math.max(ANSWER_RETRY_MS, sent.retryAfterMs ?? 0)
    }
    // Refused for good. After a lost reply that can mean the phone already has it.
    if (code?.taken === false) {
      discardCode(code.deviceId)
      this.codes.delete(requestId)
    }
    return 0
  }
}
