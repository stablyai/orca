import type { ProviderRelayOutstandingRequest } from '../../daemon/protocol/daemon-provider-relay-protocol'
import { PromptResponseSchema, type PromptResponse } from '../generated/acp-protocol.generated'
import type { KeptAcpAdoptedPrompt } from '../process/acp-structured-connection'
import { settleAcpSessionCall } from '../protocol/acp-session-call'
import type { AcpResponse } from '../transport/acp-response-settlement'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import type { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'

type Outcome = { ok: true; value: PromptResponse } | { ok: false; error: unknown }
type AdoptedSlot = {
  readonly requestId: number
  readonly sessionId: string
  readonly replayedWhole: boolean
  delivered: boolean
  outcome?: Outcome
  onWireResult?: (r: PromptResponse) => void
  onWireError?: (e: unknown) => void
  readonly deferred: PromiseWithResolvers<PromptResponse>
}

export type AcpAdoptedPromptHooks = {
  router: AcpSharedServerSessionRouter
  adoptEarlier: (id: number, settle: (r: AcpResponse) => PromptResponse) => Promise<PromptResponse>
  trackPrompt: <T>(sid: string, send: (onId: (id: number) => void) => Promise<T>, adopted: boolean) => Promise<T>
  deliverToLease: (lease: AcpSharedServerLease, run: () => void) => void
}

/** Pre-adopts outstanding prompts per session on a reattached shared server in wire frame order. */
export class AcpSharedServerAdoptedPrompts {
  private readonly byId = new Map<number, AdoptedSlot>()
  private readonly bySession = new Map<string, AdoptedSlot[]>()

  constructor(private readonly hooks: AcpAdoptedPromptHooks) {}

  prepare(outstanding: readonly ProviderRelayOutstandingRequest[], kept: ReadonlySet<string>): void {
    const solo = kept.size === 1 ? [...kept][0] : undefined
    for (const req of outstanding) {
      const sid = req.sessionId ?? solo
      if (req.method === 'session/prompt' && typeof req.id === 'number' && sid && kept.has(sid) && !this.byId.has(req.id)) {
        this.preAdopt(sid, req.id, req.replayedWhole === true)
      }
    }
  }

  hasForSession = (sid: string): boolean => (this.bySession.get(sid)?.length ?? 0) > 0
  replayedWhole = (sid: string): boolean => this.bySession.get(sid)?.[0]?.replayedWhole === true

  forSession(sid: string): KeptAcpAdoptedPrompt[] {
    return (this.bySession.get(sid) ?? []).map((slot) => ({
      answered: (received, rejected) => {
        if (slot.delivered && slot.outcome) {
          if (slot.outcome.ok) {
            received?.(slot.outcome.value)
          } else {
            rejected?.(slot.outcome.error)
          }
          return slot.deferred.promise
        }
        slot.onWireResult = received
        slot.onWireError = rejected
        return slot.deferred.promise
      }
    }))
  }

  clearSession(sid: string, error: Error): void {
    const slots = this.bySession.get(sid)
    this.bySession.delete(sid)
    slots?.forEach((slot) => (this.byId.delete(slot.requestId), this.rejectSlot(slot, error)))
  }

  disposeAll(error: Error): void {
    this.byId.forEach((slot) => this.rejectSlot(slot, error))
    this.byId.clear()
    this.bySession.clear()
  }

  private rejectSlot(slot: AdoptedSlot, error: Error): void {
    if (!slot.delivered) {
      slot.delivered = true
      slot.outcome ??= { ok: false, error }
      slot.onWireError?.(error)
      slot.deferred.reject(error)
    }
  }

  private preAdopt(sid: string, id: number, replayedWhole: boolean): void {
    const deferred = Promise.withResolvers<PromptResponse>()
    deferred.promise.catch(() => {})
    const slot: AdoptedSlot = { requestId: id, sessionId: sid, replayedWhole, delivered: false, deferred }
    this.byId.set(id, slot)
    this.bySession.set(sid, [...(this.bySession.get(sid) ?? []), slot].sort((a, b) => a.requestId - b.requestId))
    void this.hooks.trackPrompt(sid, (onId) => (onId(id), deferred.promise), true).catch(() => {})
    const deliver = (outcome: Outcome): void => {
      if (slot.delivered) {
        return
      }
      slot.delivered = true
      if (this.byId.delete(id)) {
        const rest = this.bySession.get(sid)?.filter((s) => s.requestId !== id)
        if (!rest?.length) {
          this.bySession.delete(sid)
        } else {
          this.bySession.set(sid, rest)
        }
      }
      if (outcome.ok) {
        slot.onWireResult?.(outcome.value)
        slot.deferred.resolve(outcome.value)
      } else {
        slot.onWireError?.(outcome.error)
        slot.deferred.reject(outcome.error)
      }
    }
    const onWire = (outcome: Outcome): void => {
      if (slot.outcome) {
        return
      }
      slot.outcome = outcome
      if (!this.hooks.router.enqueueSettlement(sid, () => deliver(outcome))) {
        const lease = this.hooks.router.leaseFor(sid)
        if (lease) {
          this.hooks.deliverToLease(lease, () => deliver(outcome))
        } else {
          deliver(outcome)
        }
      }
    }
    const settle = settleAcpSessionCall('session/prompt', PromptResponseSchema, undefined)
    void this.hooks
      .adoptEarlier(id, (res) => {
        try {
          const value = settle(res)
          onWire({ ok: true, value })
          return value
        } catch (error) {
          onWire({ ok: false, error })
          throw error
        }
      })
      .then((value) => onWire({ ok: true, value }), (error: unknown) => onWire({ ok: false, error }))
  }
}
