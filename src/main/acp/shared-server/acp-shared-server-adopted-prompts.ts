import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { PromptResponseSchema, type PromptResponse } from '../generated/acp-protocol.generated'
import { settleAcpSessionCall } from '../protocol/acp-session-call'
import type { AcpResponse } from '../transport/acp-response-settlement'
import type { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'
import type {
  AcpSharedServerKeepStateStore,
  KeptAcpSharedPrompt
} from './acp-shared-server-keep-state'
import type { AdoptedPromptSlot } from './acp-shared-server-kept-lease'
import type { AcpSharedServerUnclaimedBuffer } from './acp-shared-server-unclaimed-buffer'

/** Tracks pre-adopted prompts on a reattached shared server and settles them in wire frame order. */
export class AcpSharedServerAdoptedPrompts {
  private readonly byRequestId = new Map<number, AdoptedPromptSlot>()
  private readonly bySession = new Map<string, AdoptedPromptSlot[]>()

  constructor(
    private readonly child: RelayedProviderChild,
    private readonly state: AcpSharedServerKeepStateStore,
    private readonly ackFloor: AcpSharedServerAckFloor,
    private readonly unclaimed: AcpSharedServerUnclaimedBuffer,
    private readonly adoptEarlierPrompt: (
      requestId: number,
      settle: (response: AcpResponse) => PromptResponse
    ) => Promise<PromptResponse>,
    private readonly markLeaseDirty: (chatId: string) => void
  ) {}

  forSession = (id: string): AdoptedPromptSlot[] => [...(this.bySession.get(id) ?? [])]

  prepareReattachedSessions(): void {
    const sessions = this.state.allSessions()
    const attachFrom = this.child.attachedFrom
    for (const saved of sessions) {
      this.unclaimed.register(saved.providerSessionId, saved.chatId)
      const savedActive = saved.prompts.filter(
        (p) => p.settledAtSeq === undefined || p.settledAtSeq > attachFrom
      )
      const prompts =
        savedActive.length > 0 || sessions.length !== 1
          ? savedActive
          : (this.child.attachResult?.outstanding ?? [])
              .filter(
                (r): r is { id: number; method: string; replayedWhole?: true } =>
                  r.method === 'session/prompt' && typeof r.id === 'number'
              )
              .map((r) => ({
                requestId: r.id,
                clientMessageId: '',
                sentAtSeq: r.replayedWhole ? attachFrom : 0
              }))
      prompts.forEach((p) => this.preAdopt(saved.chatId, saved.providerSessionId, p))
    }
  }

  finish(chatId: string, providerSessionId: string, requestId: number): void {
    if (!this.byRequestId.delete(requestId)) {
      return
    }
    const list = this.bySession
      .get(providerSessionId)
      ?.filter((s) => s.prompt.requestId !== requestId)
    if (!list || list.length === 0) {
      this.bySession.delete(providerSessionId)
    } else {
      this.bySession.set(providerSessionId, list)
    }
    this.markLeaseDirty(chatId)
    this.state.recordPromptSettled(chatId, requestId, this.ackFloor.currentSeq)
    this.ackFloor.notePromptEnd(providerSessionId, requestId)
  }

  clearSession(providerSessionId: string, error: Error): void {
    const slots = this.bySession.get(providerSessionId)
    if (!slots) {
      return
    }
    this.bySession.delete(providerSessionId)
    for (const slot of slots) {
      this.byRequestId.delete(slot.prompt.requestId)
      this.ackFloor.notePromptEnd(providerSessionId, slot.prompt.requestId)
      this.rejectSlot(slot, error)
    }
  }

  disposeAll(error: Error): void {
    this.byRequestId.forEach((slot) => this.rejectSlot(slot, error))
    this.byRequestId.clear()
    this.bySession.clear()
  }

  private rejectSlot(slot: AdoptedPromptSlot, error: Error): void {
    if (!slot.delivered) {
      slot.delivered = true
      slot.deferred.reject(error)
    }
  }

  private preAdopt(chatId: string, providerSessionId: string, prompt: KeptAcpSharedPrompt): void {
    const deferred = Promise.withResolvers<PromptResponse>()
    deferred.promise.catch(() => {})
    const slot: AdoptedPromptSlot = { prompt, providerSessionId, delivered: false, deferred }
    this.byRequestId.set(prompt.requestId, slot)
    const list = [...(this.bySession.get(providerSessionId) ?? []), slot].sort(
      (a, b) => a.prompt.requestId - b.prompt.requestId
    )
    this.bySession.set(providerSessionId, list)
    const floorSeq =
      prompt.sentAtSeq > this.child.attachedFrom ? prompt.sentAtSeq : this.child.attachedFrom + 1
    this.ackFloor.notePromptStart(providerSessionId, prompt.requestId, floorSeq)
    const deliver = (outcome: NonNullable<AdoptedPromptSlot['outcome']>): void => {
      if (slot.delivered) {
        return
      }
      slot.delivered = true
      this.finish(chatId, providerSessionId, prompt.requestId)
      if (outcome.ok) {
        slot.onWireResult?.(outcome.value)
        slot.deferred.resolve(outcome.value)
      } else {
        slot.onWireError?.(outcome.error)
        slot.deferred.reject(outcome.error)
      }
    }
    const onWire = (outcome: NonNullable<AdoptedPromptSlot['outcome']>): void => {
      if (slot.outcome) {
        return
      }
      slot.outcome = outcome
      if (!this.unclaimed.enqueuePromptSettled(providerSessionId, () => deliver(outcome))) {
        deliver(outcome)
      }
    }
    const settle = settleAcpSessionCall('session/prompt', PromptResponseSchema, undefined)
    void this.adoptEarlierPrompt(prompt.requestId, (response) => {
      try {
        const value = settle(response)
        onWire({ ok: true, value })
        return value
      } catch (error) {
        onWire({ ok: false, error })
        throw error
      }
    }).then(
      (value) => onWire({ ok: true, value }),
      (error: unknown) => onWire({ ok: false, error })
    )
  }
}
