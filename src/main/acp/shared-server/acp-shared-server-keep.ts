import { BoundedMap } from '../../../shared/collections/bounded-map'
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
  type InitializeResponse,
  type PromptResponse
} from '../generated/acp-protocol.generated'
import { acpRelayOpenWork } from '../process/acp-relay-work-markers'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpResponse } from '../transport/acp-response-settlement'
import type { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'
import { AcpSharedServerAdoptedPrompts } from './acp-shared-server-adopted-prompts'
import type { AcpSharedServerKeepStateStore } from './acp-shared-server-keep-state'
import {
  createKeptSharedLeaseSession,
  type AcpKeptSessionLike
} from './acp-shared-server-kept-lease'
import {
  AcpSharedServerUnclaimedBuffer,
  PARKED_REQUEST_TIMEOUT_MS,
  type AcpUnclaimedLeaseSink
} from './acp-shared-server-unclaimed-buffer'

const HANDED_BACK_IDLE_STOP_MS = 60_000
const MAX_ENDED_CHATS = 512

export type AcpKeptLeaseHandle = AcpUnclaimedLeaseSink & {
  readonly sessionId?: string
  readonly handedOff: boolean
  markHandedOffForQuit: () => void
}
export type AcpKeptServerHost = {
  readonly leases: ReadonlySet<AcpKeptLeaseHandle>
  isExited: () => boolean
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
  readonly endedChats = new BoundedMap<string, true>({ maxEntries: MAX_ENDED_CHATS })
  readonly initializeResponse: InitializeResponse | null
  readonly requestFloor: number
  handedOff = false
  toDaemon = false
  private relayOutputReleased = false
  private readonly unclaimed: AcpSharedServerUnclaimedBuffer
  private readonly adopted: AcpSharedServerAdoptedPrompts
  private readonly dirtyLeases = new Map<string, number>()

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
    this.adopted = new AcpSharedServerAdoptedPrompts(
      child,
      state,
      ackFloor,
      this.unclaimed,
      (id, settle) => host.adoptEarlierPrompt(id, settle),
      (chatId) => this.markLeaseDirty(chatId)
    )
    this.initializeResponse = reattached ? parseInitialize(child.initializeLine) : null
    this.requestFloor = reattached ? (child.attachResult?.maxClientRequestId ?? 0) : 0
    if (reattached) {
      this.adopted.prepareReattachedSessions()
    } else {
      this.relayOutputReleased = true
    }
  }

  hasUnclaimedSessions = (): boolean => this.unclaimed.size > 0
  hasKeptSession = (chatId: string): boolean => this.state.session(chatId) !== undefined
  isAuthenticated = (id: string): boolean => this.reattached && this.state.isAuthenticated(id)

  durable = async (force: boolean): Promise<boolean> => {
    if (!(await this.state.ensureDurable(force))) {
      return false
    }
    const ids = new Set(this.dirtyLeases.keys())
    if (force) {
      this.host.leases.forEach((l) => l.sessionId && ids.add(l.sessionId))
    }
    const results = await Promise.all(
      [...ids].map(async (id) => {
        const gen = this.dirtyLeases.get(id)
        const ok = await providerRelayChatDurable(id, force)
        if (ok && gen !== undefined && this.dirtyLeases.get(id) === gen) {
          this.dirtyLeases.delete(id)
        }
        return ok
      })
    )
    if (!results.every(Boolean)) {
      return false
    }
    this.state.pruneAckedPrompts(this.ackFloor.safeAckedSeq())
    return true
  }

  partEnded(chatId: string, workload: string): void {
    this.endedChats.set(chatId, true)
    this.clearChat(chatId, 'ACP kept session ended')
    void endProviderRelayPooledRunPart(chatId, workload)
  }

  detachForQuit(lease: AcpKeptLeaseHandle, open: ProviderRelayOpenWork | null): void {
    if (lease.handedOff || !this.host.leases.has(lease)) {
      return
    }
    this.ackFloor.freezeForHandoff()
    if (lease.sessionId) {
      this.markLeaseDirty(lease.sessionId)
      if (open) {
        this.state.recordOpenWork(lease.sessionId, {
          tasks: (open.task ?? []).flatMap((k) => k[0] ?? []),
          subagents: (open.subagent ?? []).flatMap((k) => k[0] ?? [])
        })
      }
    }
    lease.markHandedOffForQuit()
    this.settleQuit()
  }

  settleQuit(): void {
    if (!providerRelayQuitting() || this.handedOff || this.toDaemon || this.host.isExited()) {
      return
    }
    const leases = [...this.host.leases]
    if (leases.some((l) => !l.handedOff)) {
      return
    }
    if (leases.length > 0 || this.unclaimed.size > 0 || this.reattached) {
      this.handedOff = true
      this.ackFloor.freezeForHandoff()
      trackProviderRelayQuitWork(
        this.state
          .flush()
          .then(() => detachProviderRelayForQuit(this.relayChatKey, this.mergedDetachOpenWork()))
      )
      return
    }
    trackProviderRelayQuitWork(this.host.close())
  }

  async handToDaemon(): Promise<boolean> {
    this.toDaemon = true
    await this.state.flush()
    const opts = { idleStopMs: HANDED_BACK_IDLE_STOP_MS, forgettable: [] }
    this.toDaemon = await detachProviderRelayToDaemon(
      this.relayChatKey,
      this.mergedDetachOpenWork,
      opts
    )
    return this.toDaemon
  }

  notePromptSettled(chatId: string | undefined, sessionId: string, requestId: number): void {
    if (chatId) {
      this.markLeaseDirty(chatId)
      this.state.recordPromptSettled(chatId, requestId, this.ackFloor.currentSeq)
    }
    this.ackFloor.notePromptEnd(sessionId, requestId)
  }

  observeNotification(method: string, params: unknown): void {
    if (method !== 'session/update' || !isRecord(params)) {
      return
    }
    this.ackFloor.noteSessionUpdate(params)
    const id = typeof params.sessionId === 'string' ? params.sessionId : null
    if (!id) {
      return
    }
    const chatId = this.state.chatIdForProvider(id)
    if (chatId) {
      this.markLeaseDirty(chatId)
    }
    if (isRecord(params.update)) {
      this.state.recordSessionUpdate(id, params.update)
    }
  }

  private currentSeq = (): number | null => this.child.stdout.relayRecords.seq?.() ?? null

  bufferUnclaimedNotification = (id: string, method: string, params: unknown) =>
    this.unclaimed.bufferNotification(id, method, params, this.currentSeq())

  parkUnclaimedRequest = (id: string, method: string, params: unknown, ctx: AcpRequestContext) =>
    this.unclaimed.parkRequest(id, method, params, ctx, this.currentSeq())

  dropSession(chatId: string): void {
    const providerSessionId = this.clearChat(chatId, 'ACP unclaimed session dropped')
    if (providerSessionId && !this.host.isExited() && !this.handedOff) {
      void this.host.closeSession(providerSessionId).catch(() => undefined)
    }
  }

  disposeOnExit(error: Error): void {
    this.state.dispose()
    this.unclaimed.dropAll(error)
    this.dirtyLeases.clear()
    this.adopted.disposeAll(error)
  }

  createLeaseKeptSession(chatId: string, lease: AcpKeptLeaseHandle): AcpKeptSessionLike | null {
    const saved = this.reattached ? this.state.session(chatId) : undefined
    if (!saved || !this.initializeResponse) {
      return null
    }
    return createKeptSharedLeaseSession({
      child: this.child,
      initialize: this.initializeResponse,
      saved,
      promptSlots: this.adopted.forSession(saved.providerSessionId),
      unclaimedTruncatedThrough: this.unclaimed.truncatedThrough(saved.providerSessionId),
      deliverNotification: (method, params) => lease.deliverNotification(method, params),
      onPromptSettled: (requestId) =>
        this.adopted.finish(chatId, saved.providerSessionId, requestId),
      onReleaseOutput: () => {
        this.unclaimed.claimAndDrain(saved.providerSessionId, lease)
        if (!this.relayOutputReleased) {
          this.relayOutputReleased = true
          this.child.releaseOutput()
        }
      }
    })
  }

  private clearChat(chatId: string, reason: string): string | null {
    this.dirtyLeases.delete(chatId)
    const saved = this.state.session(chatId)
    if (!saved) {
      return null
    }
    this.unclaimed.drop(saved.providerSessionId)
    this.adopted.clearSession(saved.providerSessionId, new AcpConnectionClosedError(reason))
    this.state.removeSession(chatId)
    return saved.providerSessionId
  }

  private markLeaseDirty = (id: string): void => {
    this.dirtyLeases.set(id, (this.dirtyLeases.get(id) ?? 0) + 1)
  }

  private mergedDetachOpenWork = (): ProviderRelayOpenWork =>
    acpRelayOpenWork(this.state.mergedOpenWork())
}
