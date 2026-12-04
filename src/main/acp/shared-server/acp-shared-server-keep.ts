import {
  detachProviderRelayForQuit,
  detachProviderRelayToDaemon,
  providerRelayChatDurable,
  providerRelayQuitting,
  trackProviderRelayQuitWork
} from '../../provider-relay/app-provider-relays'
import { endProviderRelayPooledRunPart } from '../../provider-relay/provider-relay-placed-records'
import type { ProviderRelayOpenWork } from '../../provider-relay/provider-relay-attached-agents'
import { jsonRpcResultOf } from '../../provider-relay/relayed-json-rpc-lines'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import {
  ACP_PROTOCOL_VERSION,
  InitializeResponseSchema,
  PromptResponseSchema,
  type InitializeResponse,
  type PromptResponse
} from '../generated/acp-protocol.generated'
import { acpRelayOpenWork } from '../process/acp-relay-work-markers'
import { settleAcpSessionCall } from '../protocol/acp-session-call'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpResponse } from '../transport/acp-response-settlement'
import type { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'
import type {
  AcpSharedServerKeepStateStore,
  KeptAcpSharedPrompt
} from './acp-shared-server-keep-state'
import {
  createKeptSharedLeaseSession,
  type AcpKeptSessionLike,
  type AdoptedPromptSlot
} from './acp-shared-server-kept-lease'
import {
  AcpSharedServerUnclaimedBuffer,
  PARKED_REQUEST_TIMEOUT_MS,
  type AcpUnclaimedLeaseSink
} from './acp-shared-server-unclaimed-buffer'

const HANDED_BACK_IDLE_STOP_MS = 60_000

export type AcpKeptLeaseHandle = AcpUnclaimedLeaseSink & {
  readonly sessionId?: string
  readonly handedOff: boolean
  markHandedOffForQuit: () => void
}

export type AcpKeptServerHost = {
  readonly leases: ReadonlySet<AcpKeptLeaseHandle>
  readonly exited: boolean
  close: () => Promise<boolean>
  adoptEarlierPrompt: (
    requestId: number,
    settle: (response: AcpResponse) => PromptResponse
  ) => Promise<PromptResponse>
  closeSession: (providerSessionId: string) => Promise<unknown>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseInitialize(line: string | null): InitializeResponse | null {
  const parsed = InitializeResponseSchema.safeParse(jsonRpcResultOf(line))
  return parsed.success && parsed.data.protocolVersion === ACP_PROTOCOL_VERSION ? parsed.data : null
}

/** Relayed shared-server keep-alive, quit handoff, warm reattach, and multi-session replay state. */
export class AcpSharedServerKeep {
  readonly endedChats = new Set<string>()
  readonly initializeResponse: InitializeResponse | null
  readonly requestFloor: number
  handedOff = false
  toDaemon = false
  private relayOutputReleased = false
  private readonly unclaimed: AcpSharedServerUnclaimedBuffer
  private readonly adoptedPrompts = new Map<number, AdoptedPromptSlot>()

  constructor(
    private readonly host: AcpKeptServerHost,
    readonly relayChatKey: string,
    readonly relayId: string,
    readonly child: RelayedProviderChild,
    readonly state: AcpSharedServerKeepStateStore,
    readonly ackFloor: AcpSharedServerAckFloor,
    readonly reattached: boolean,
    parkedRequestTimeoutMs = PARKED_REQUEST_TIMEOUT_MS
  ) {
    this.unclaimed = new AcpSharedServerUnclaimedBuffer(ackFloor, parkedRequestTimeoutMs)
    this.initializeResponse = reattached ? parseInitialize(child.initializeLine) : null
    this.requestFloor = reattached ? (child.attachResult?.maxClientRequestId ?? 0) : 0
    if (reattached) {
      this.prepareReattachedSessions()
    } else {
      this.relayOutputReleased = true
    }
  }

  hasUnclaimedSessions = (): boolean => this.unclaimed.size > 0
  hasKeptSession = (chatId: string): boolean => this.state.session(chatId) !== undefined
  isAuthenticated = (methodId: string): boolean =>
    this.reattached && this.state.isAuthenticated(methodId)

  durable = async (force: boolean): Promise<boolean> => {
    if (!(await this.state.ensureDurable(force))) {
      return false
    }
    const chatIds = [...this.host.leases].flatMap((lease) =>
      lease.sessionId ? [lease.sessionId] : []
    )
    if (chatIds.length > 0) {
      const settled = await Promise.all(chatIds.map((id) => providerRelayChatDurable(id, force)))
      if (!settled.every(Boolean)) {
        return false
      }
    }
    this.state.pruneAckedPrompts(this.ackFloor.safeAckedSeq())
    return true
  }

  partEnded(chatId: string, workload: string): void {
    this.endedChats.add(chatId)
    const saved = this.state.session(chatId)
    if (saved) {
      this.unclaimed.drop(saved.providerSessionId)
      this.state.removeSession(chatId)
    }
    void endProviderRelayPooledRunPart(chatId, workload)
  }

  detachForQuit(lease: AcpKeptLeaseHandle, open: ProviderRelayOpenWork | null): void {
    if (lease.handedOff || !this.host.leases.has(lease)) {
      return
    }
    if (lease.sessionId && open) {
      this.state.recordOpenWork(lease.sessionId, {
        tasks: (open.task ?? []).flatMap((key) => key[0] ?? []),
        subagents: (open.subagent ?? []).flatMap((key) => key[0] ?? [])
      })
    }
    lease.markHandedOffForQuit()
    this.settleQuit()
  }

  settleQuit(): void {
    if (!providerRelayQuitting() || this.handedOff || this.host.exited) {
      return
    }
    const leases = [...this.host.leases]
    if (leases.some((lease) => !lease.handedOff)) {
      return
    }
    this.handedOff = true
    if (leases.length > 0 || this.unclaimed.size > 0 || this.reattached) {
      trackProviderRelayQuitWork(
        this.state
          .flush()
          .then(() => detachProviderRelayForQuit(this.relayChatKey, this.mergedDetachOpenWork()))
      )
    } else {
      trackProviderRelayQuitWork(this.host.close())
    }
  }

  async handToDaemon(): Promise<boolean> {
    this.toDaemon = true
    await this.state.flush()
    const handed = await detachProviderRelayToDaemon(
      this.relayChatKey,
      () => this.mergedDetachOpenWork(),
      { idleStopMs: HANDED_BACK_IDLE_STOP_MS, forgettable: [] }
    )
    this.toDaemon = handed
    return handed
  }

  observeNotification(method: string, params: unknown): void {
    if (method !== 'session/update' || !isRecord(params)) {
      return
    }
    this.ackFloor.noteSessionUpdate(params)
    const providerSessionId = typeof params.sessionId === 'string' ? params.sessionId : null
    const update = isRecord(params.update) ? params.update : null
    if (providerSessionId && update) {
      this.state.recordSessionUpdate(providerSessionId, update)
    }
  }

  bufferUnclaimedNotification(providerSessionId: string, method: string, params: unknown): boolean {
    return this.unclaimed.bufferNotification(
      providerSessionId,
      method,
      params,
      this.child.stdout.relayRecords.seq()
    )
  }

  parkUnclaimedRequest(
    providerSessionId: string,
    method: string,
    params: unknown,
    context: AcpRequestContext
  ): Promise<unknown> | undefined {
    return this.unclaimed.parkRequest(
      providerSessionId,
      method,
      params,
      context,
      this.child.stdout.relayRecords.seq()
    )
  }

  dropSession(chatId: string): void {
    const saved = this.state.session(chatId)
    if (!saved) {
      return
    }
    this.unclaimed.drop(saved.providerSessionId)
    this.state.removeSession(chatId)
    if (!this.host.exited && !this.handedOff) {
      void this.host.closeSession(saved.providerSessionId).catch(() => undefined)
    }
  }

  disposeOnExit(error: Error): void {
    this.state.dispose()
    this.unclaimed.dropAll(error)
    for (const slot of this.adoptedPrompts.values()) {
      if (!slot.delivered) {
        slot.delivered = true
        slot.deferred.reject(error)
      }
    }
    this.adoptedPrompts.clear()
  }

  createLeaseKeptSession(chatId: string, lease: AcpKeptLeaseHandle): AcpKeptSessionLike | null {
    const saved = this.reattached ? this.state.session(chatId) : undefined
    if (!saved || !this.initializeResponse) {
      return null
    }
    const promptSlots = [...this.adoptedPrompts.values()]
      .filter((slot) => slot.providerSessionId === saved.providerSessionId)
      .sort((a, b) => a.prompt.requestId - b.prompt.requestId)
    return createKeptSharedLeaseSession({
      child: this.child,
      initialize: this.initializeResponse,
      saved,
      promptSlots,
      deliverNotification: (method, params) => lease.deliverNotification(method, params),
      onPromptSettled: (requestId) => {
        this.adoptedPrompts.delete(requestId)
        this.state.recordPromptSettled(chatId, requestId, this.ackFloor.currentSeq)
        this.ackFloor.notePromptEnd(saved.providerSessionId, requestId)
      },
      onReleaseOutput: () => {
        this.unclaimed.claimAndDrain(saved.providerSessionId, lease)
        if (!this.relayOutputReleased) {
          this.relayOutputReleased = true
          this.child.releaseOutput()
        }
      }
    })
  }

  private prepareReattachedSessions(): void {
    const sessions = this.state.allSessions()
    const attachFrom = this.child.attachedFrom
    for (const saved of sessions) {
      this.unclaimed.register(saved.providerSessionId, saved.chatId)
      let activePrompts = saved.prompts.filter(
        (prompt) => prompt.settledAtSeq === undefined || prompt.settledAtSeq > attachFrom
      )
      // Crash-fallback when a single-session server quit before flushing the prompt entry.
      if (activePrompts.length === 0 && sessions.length === 1) {
        activePrompts = (this.child.attachResult?.outstanding ?? [])
          .filter(
            (req): req is { id: number; method: string; replayedWhole?: true } =>
              req.method === 'session/prompt' && typeof req.id === 'number'
          )
          .map((req) => ({
            requestId: req.id,
            clientMessageId: '',
            sentAtSeq: req.replayedWhole ? attachFrom : 0
          }))
      }
      for (const prompt of activePrompts) {
        this.preAdoptPrompt(saved.providerSessionId, prompt)
      }
    }
  }

  private preAdoptPrompt(providerSessionId: string, prompt: KeptAcpSharedPrompt): void {
    const deferred = Promise.withResolvers<PromptResponse>()
    deferred.promise.catch(() => {})
    const slot: AdoptedPromptSlot = { prompt, providerSessionId, delivered: false, deferred }
    this.adoptedPrompts.set(prompt.requestId, slot)
    this.ackFloor.notePromptStart(
      providerSessionId,
      prompt.requestId,
      prompt.sentAtSeq > this.child.attachedFrom ? prompt.sentAtSeq : this.child.attachedFrom + 1
    )
    const deliver = (outcome: NonNullable<AdoptedPromptSlot['outcome']>): void => {
      if (slot.delivered) {
        return
      }
      slot.delivered = true
      if (outcome.ok) {
        slot.deferred.resolve(outcome.value)
      } else {
        slot.deferred.reject(outcome.error)
      }
    }
    const onWireSettled = (outcome: NonNullable<AdoptedPromptSlot['outcome']>): void => {
      slot.outcome = outcome
      if (!this.unclaimed.enqueuePromptSettled(providerSessionId, () => deliver(outcome))) {
        deliver(outcome)
      }
    }
    void this.host
      .adoptEarlierPrompt(
        prompt.requestId,
        settleAcpSessionCall('session/prompt', PromptResponseSchema, undefined)
      )
      .then(
        (value) => onWireSettled({ ok: true, value }),
        (error: unknown) => onWireSettled({ ok: false, error })
      )
  }

  private mergedDetachOpenWork = (): ProviderRelayOpenWork =>
    acpRelayOpenWork(this.state.mergedOpenWork())
}
