import { createHmac, randomBytes } from 'node:crypto'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveCodexHomeProcessLockKey } from '../../../codex-cli/codex-home-process-lock'
import { refreshRetryFor, type RefreshRetry } from './codex-usage-refresh-retry'
import { readCodexStoredLogin } from './codex-backend-auth'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import type { CodexProbeContact } from './codex-rpc-failure-kind'

type Outcome = 'ok' | 'strike' | 'hold' | 'none'
type Slot = { failures: number; inFlight: number; last?: ProviderRateLimits }

const MAX_AUTOMATIC_FAILURES = 3
// Rotated-out bearers keep their strikes; evicting the oldest stops them crowding out new logins.
const MAX_TRACKED_LOGINS = 256
// Process-scoped so a fingerprint names a login only for this run and stores no token.
const fingerprintKey = randomBytes(32)
const directSlots = new Map<string, Slot>()
const probeSlots = new Map<string, Slot>()

function fingerprint(material: string): string {
  return createHmac('sha256', fingerprintKey).update(material).digest('base64url')
}

function isHeld(slots: Map<string, Slot>, key: string): boolean {
  const slot = slots.get(key)
  return slot !== undefined && slot.failures + slot.inFlight >= MAX_AUTOMATIC_FAILURES
}

function trackSlot(slots: Map<string, Slot>, key: string): Slot {
  const existing = slots.get(key)
  if (existing) {
    return existing
  }
  for (const [oldKey, oldSlot] of slots) {
    if (slots.size < MAX_TRACKED_LOGINS) {
      break
    }
    if (oldSlot.inFlight === 0) {
      slots.delete(oldKey)
    }
  }
  const slot = { failures: 0, inFlight: 0 }
  slots.set(key, slot)
  return slot
}

/** Reserves synchronously before sending; a held login sends only by spending the Refresh's one try. */
function reserve(slots: Map<string, Slot>, key: string, retry: RefreshRetry | null): Slot | null {
  if (isHeld(slots, key)) {
    if (!retry?.available) {
      return null
    }
    retry.available = false
  }
  const slot = trackSlot(slots, key)
  slot.inFlight += 1
  return slot
}

function settle(slots: Map<string, Slot>, key: string, slot: Slot, outcome: Outcome): void {
  slot.inFlight -= 1
  if (outcome === 'ok') {
    slot.failures = 0
    slot.last = undefined
  } else if (outcome !== 'none') {
    slot.failures = outcome === 'hold' ? MAX_AUTOMATIC_FAILURES : slot.failures + 1
  }
  if (slot.failures === 0 && slot.inFlight === 0) {
    slots.delete(key)
  }
}

/** Sends an automatic usage or metadata GET unless that endpoint refused this bearer three times. */
export async function sendGuardedCodexGet(
  url: string,
  init: RequestInit,
  options: CodexRateLimitFetchOptions | undefined,
  send: () => Promise<Response>
): Promise<Response> {
  const bearer = new Headers(init.headers).get('authorization') ?? ''
  const key = `${new URL(url).pathname}\n${fingerprint(bearer)}`
  const slot = reserve(directSlots, key, refreshRetryFor(options))
  if (!slot) {
    if (!directSlots.get(key)?.failures) {
      throw new Error('Codex usage check is held')
    }
    // Replays the saved refusal without sending.
    return new Response(null, { status: 401, statusText: 'Unauthorized' })
  }
  let status: number | null = null
  try {
    const response = await send()
    status = response.status
    return response
  } finally {
    // Only an observed 401 counts; network errors, 429 and 5xx release the reservation.
    settle(
      directSlots,
      key,
      slot,
      status === 401 ? 'strike' : status !== null && status < 300 ? 'ok' : 'none'
    )
  }
}

/** Keys a home's probe count by its stored login, so a replaced login starts fresh; keyring logins share one. */
export async function codexProbeKey(
  options: CodexRateLimitFetchOptions | undefined
): Promise<string> {
  const login = await readCodexStoredLogin(options?.codexHomePath, options?.signal)
  const home = resolveCodexHomeProcessLockKey(options?.codexHomePath)
  return `${home}\n${login === null ? 'keyring' : fingerprint(login)}`
}

/** The result a held probe replays (null when none was saved), or undefined when the probe may run. */
export function heldCodexProbeReplay(
  key: string,
  options: CodexRateLimitFetchOptions | undefined
): ProviderRateLimits | null | undefined {
  return isHeld(probeSlots, key) && !refreshRetryFor(options)?.available
    ? (probeSlots.get(key)?.last ?? null)
    : undefined
}

/** Runs one app-server probe under the home's cap; callers hold the home process lock. */
export async function runGuardedCodexProbe(
  key: string,
  options: CodexRateLimitFetchOptions | undefined,
  probe: (onContact: (contact: CodexProbeContact) => void) => Promise<ProviderRateLimits | null>
): Promise<ProviderRateLimits | null> {
  const retry = refreshRetryFor(options)
  const hadRetry = retry?.available === true
  const slot = reserve(probeSlots, key, retry)
  if (!slot) {
    return probeSlots.get(key)?.last ?? null
  }
  const spentRetry = hadRetry && retry?.available === false
  const seen: { contact: CodexProbeContact } = { contact: 'none' }
  let result: ProviderRateLimits | null = null
  try {
    result = await probe((contact) => (seen.contact = contact))
    return result
  } finally {
    const { contact } = seen
    if (contact === 'none' && spentRetry && retry) {
      // Nothing reached the provider, so a held direct GET may still use the Refresh.
      retry.available = true
    }
    const outcome = contact === 'refused' ? 'hold' : contact === 'unknown' ? 'strike' : contact
    if ((outcome === 'hold' || outcome === 'strike') && result && !options?.signal?.aborted) {
      slot.last = result
    }
    settle(probeSlots, key, slot, outcome)
  }
}
