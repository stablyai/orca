import type { z } from 'zod'
import {
  detachProviderRelayForQuit,
  detachProviderRelayToDaemon,
  providerRelayQuitting,
  registerPooledProviderRelayChat,
  trackProviderRelayQuitWork,
  type ProviderRelayOpenWork
} from '../../provider-relay/app-provider-relays'
import { endProviderRelayPooledRunPart } from '../../provider-relay/provider-relay-placed-records'
import { settleRelayedReplay } from '../../provider-relay/relayed-provider-replay-settle'
import type { AuthenticateResponse, InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpKeptSessionLike } from '../process/acp-structured-connection'
import {
  callAcpSession,
  settleAcpSessionCall,
  type AcpSessionCallOptions
} from '../protocol/acp-session-call'
import type { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import { AcpSharedServerAdoptedPrompts } from './acp-shared-server-adopted-prompts'
import { SHARED_SESSION_STARTS, type ParsedKeptSharedServer } from './acp-shared-server-kept-state'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import type { AcpLeaseEventDispatcher } from './acp-shared-server-lease-state'
import {
  dropUnroutedFrame,
  type AcpSharedServerSessionRouter
} from './acp-shared-server-session-router'
import type {
  AcpSharedLeaseKeepInput,
  AcpSharedServerHost,
  AcpSharedServerRelayBinding
} from './acp-shared-server-types'

const HANDED_BACK_IDLE_STOP_MS = 60_000

export type AcpSharedServerKeepBridge = {
  readonly leases: Set<AcpSharedServerLease>
  readonly router: AcpSharedServerSessionRouter
  readonly peer: AcpJsonRpcPeer
  readonly authPromises: Map<string, Promise<AuthenticateResponse>>
  readonly isExited: () => boolean
  readonly close: () => Promise<boolean>
  readonly setInitialized: (p: Promise<InitializeResponse>) => void
  readonly onHandBack: () => void
}

type LeaseKeepRecord = {
  readonly events: AcpLeaseEventDispatcher
  readonly host: AcpSharedServerHost
  readonly isClosed: () => boolean
  readonly onOverflow: (err: Error) => void
  readonly startedId: () => string | undefined
  readonly chatKey?: string
  readonly keepable: boolean
  readonly workload?: string
  handedOff: boolean
  disposeChat?: () => void
}

/** Relayed keep coordinator for one AcpSharedServer: warm reattach, quit handoff, and idle hand-back. */
export class AcpSharedServerKeep {
  readonly endedChats = new Set<string>()
  readonly unclaimed = new Set<string>()
  private readonly adopted: AcpSharedServerAdoptedPrompts | null
  private readonly chatSession = new Map<string, string>()
  private readonly leaseMap = new WeakMap<AcpSharedServerLease, LeaseKeepRecord>()
  private quitOpenWork: ProviderRelayOpenWork | null = {}
  private fenced = false
  private handedOff = false
  private outputReleased: boolean
  toDaemon = false

  constructor(
    private readonly bridge: AcpSharedServerKeepBridge,
    readonly relay: AcpSharedServerRelayBinding,
    readonly parsed: ParsedKeptSharedServer | null
  ) {
    this.outputReleased = !relay.reattached
    relay.ackFloor.earliestUnrouted = () => bridge.router.unrouted.earliestSeq()
    relay.bindDurable(async () => !this.fenced)
    bridge.router.configureKeep({
      holdUnclaimed: (sid) => this.unclaimed.has(sid),
      currentSeq: () => relay.ackFloor.currentSeq,
      onNotification: (params) => relay.ackFloor.observeSessionUpdate(params)
    })
    if (relay.reattached && parsed) {
      bridge.peer.calls.startAbove(parsed.requestFloor)
      if (parsed.initialize) {
        bridge.setInitialized(Promise.resolve(parsed.initialize))
      }
      if (parsed.authMethodId) {
        bridge.authPromises.set(parsed.authMethodId, Promise.resolve({}))
      }
      parsed.sessions.forEach((_, sid) => this.unclaimed.add(sid))
      this.adopted = new AcpSharedServerAdoptedPrompts({
        router: bridge.router,
        adoptEarlier: (id, settle) => bridge.peer.calls.adoptEarlier(id, 'session/prompt', settle),
        trackPrompt: (sid, send, adopted) => relay.ackFloor.trackPrompt(sid, send, adopted),
        deliverToLease: (lease, run) => this.deliverAdoptedSettlement(lease, run)
      })
      this.adopted.prepare(relay.child.attachResult?.outstanding ?? [], this.unclaimed)
    } else {
      this.adopted = null
    }
  }

  hasKeptSession = (sid: string | undefined): boolean =>
    sid !== undefined && this.parsed?.sessions.has(sid) === true
  hasUnclaimedSessions = (): boolean => this.unclaimed.size > 0
  isHandedOff = (lease: AcpSharedServerLease): boolean => this.leaseMap.get(lease)?.handedOff === true
  dispose = (error: Error): void => void this.adopted?.disposeAll(error)
  detachAfterHandBack = (): void => this.bridge.onHandBack()

  invoke<T>(
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
    answered: ((signedIn: boolean) => void) | undefined,
    received?: (response: T) => void,
    timeoutMs: number | null = null,
    options?: AcpSessionCallOptions
  ): Promise<T> {
    const sid =
      method === 'session/prompt' &&
      typeof params === 'object' &&
      params !== null &&
      'sessionId' in params &&
      typeof params.sessionId === 'string'
        ? params.sessionId
        : null
    if (!sid) {
      return callAcpSession(this.bridge.peer, method, params, schema, answered, received, timeoutMs, options)
    }
    return this.relay.ackFloor.trackPrompt(
      sid,
      (onId) =>
        callAcpSession(this.bridge.peer, method, params, schema, answered, received, timeoutMs, {
          ...options,
          onId: (id) => (onId(id), options?.onId?.(id))
        }),
      false
    )
  }

  bindLease(
    lease: AcpSharedServerLease,
    input: AcpSharedLeaseKeepInput,
    hooks: Omit<LeaseKeepRecord, 'chatKey' | 'keepable' | 'workload' | 'handedOff' | 'disposeChat'>
  ): AcpKeptSessionLike | null {
    const rec: LeaseKeepRecord = {
      ...hooks,
      chatKey: input.chatKey,
      keepable: input.keepable,
      workload: input.workload ?? lease.leaseId,
      handedOff: false
    }
    this.leaseMap.set(lease, rec)
    if (input.chatKey) {
      this.endedChats.delete(input.chatKey)
      if (input.keptProviderSessionId) {
        this.chatSession.set(input.chatKey, input.keptProviderSessionId)
      }
      if (input.keepable) {
        rec.disposeChat = registerPooledProviderRelayChat(input.chatKey, {
          reattached: () => lease.kept !== null,
          keepable: () => !lease.closed && !this.bridge.isExited() && !rec.handedOff,
          detachForQuit: (open) => this.detachForQuit(lease, open)
        })
      }
    }
    if (!input.keptProviderSessionId) {
      return null
    }
    hooks.events.pause()
    return this.createKeptSession(input.keptProviderSessionId, Boolean(input.freshOwed), lease)
  }

  noteStartedSession(lease: AcpSharedServerLease, providerSessionId: string): void {
    const rec = this.leaseMap.get(lease)
    if (rec?.chatKey) {
      this.chatSession.set(rec.chatKey, providerSessionId)
    }
  }

  deliverAdoptedSettlement(lease: AcpSharedServerLease, run: () => void): void {
    const rec = this.leaseMap.get(lease)
    if (rec) {
      rec.events.deliverSettlement(run, undefined, rec.isClosed, rec.onOverflow)
    } else {
      run()
    }
  }

  onAgentTurnEnded(lease: AcpSharedServerLease): void {
    const sid = this.leaseMap.get(lease)?.startedId()
    if (sid) {
      this.relay.ackFloor.agentTurnEnded(sid)
    }
  }

  releaseLease(lease: AcpSharedServerLease, nonQuitClose: boolean): void {
    const rec = this.leaseMap.get(lease)
    if (!rec) {
      return
    }
    rec.disposeChat?.()
    rec.disposeChat = undefined
    if (nonQuitClose && !rec.handedOff && rec.chatKey && rec.workload) {
      this.endedChats.add(rec.chatKey)
      const sid = rec.startedId() ?? this.chatSession.get(rec.chatKey)
      this.chatSession.delete(rec.chatKey)
      if (sid) {
        this.unclaimed.delete(sid)
        this.relay.ackFloor.dropSession(sid)
      }
      void endProviderRelayPooledRunPart(rec.chatKey, rec.workload)
    }
  }

  dropSession(chatKey: string): void {
    const sid = this.chatSession.get(chatKey)
    this.chatSession.delete(chatKey)
    if (!sid) {
      return
    }
    this.unclaimed.delete(sid)
    this.bridge.router.unrouted.take(sid).forEach(dropUnroutedFrame)
    this.adopted?.clearSession(sid, new Error('ACP kept session dropped'))
    this.relay.ackFloor.dropSession(sid)
  }

  async detachForQuit(lease: AcpSharedServerLease, open: ProviderRelayOpenWork | null): Promise<boolean> {
    const rec = this.leaseMap.get(lease)
    if (!rec || rec.handedOff || !this.bridge.leases.has(lease)) {
      return true
    }
    this.fenced = true
    if (!open) {
      this.quitOpenWork = null
    } else if (this.quitOpenWork) {
      for (const [group, keys] of Object.entries(open)) {
        this.quitOpenWork[group] = [...(this.quitOpenWork[group] ?? []), ...keys]
      }
    }
    rec.handedOff = true
    rec.events.unbind(rec.host, lease)
    this.settleQuit()
    return true
  }

  settleQuit(): void {
    if (
      !providerRelayQuitting() ||
      this.handedOff ||
      this.bridge.isExited() ||
      [...this.bridge.leases].some((l) => !this.isHandedOff(l))
    ) {
      return
    }
    this.handedOff = true
    if (this.bridge.leases.size > 0 || this.unclaimed.size > 0 || this.relay.reattached) {
      const open = this.unclaimed.size > 0 ? null : this.quitOpenWork
      trackProviderRelayQuitWork(detachProviderRelayForQuit(this.relay.chatKey, open))
    } else {
      trackProviderRelayQuitWork(this.bridge.close())
    }
  }

  handOffAllAtQuit(): Promise<boolean> {
    for (const lease of [...this.bridge.leases]) {
      const rec = this.leaseMap.get(lease)
      if (rec && !rec.handedOff && rec.keepable) {
        void this.detachForQuit(lease, {})
      }
    }
    this.settleQuit()
    return Promise.resolve(true)
  }

  async handToDaemon(): Promise<boolean> {
    this.toDaemon = true
    this.fenced = true
    const handed = await detachProviderRelayToDaemon(this.relay.chatKey, () => ({}), {
      idleStopMs: HANDED_BACK_IDLE_STOP_MS
    })
    this.toDaemon = handed
    if (!handed && !providerRelayQuitting()) {
      this.fenced = false
      this.relay.ackFloor.wakeNow()
    }
    return handed
  }

  private createKeptSession(
    sid: string,
    freshOwed: boolean,
    lease: AcpSharedServerLease
  ): AcpKeptSessionLike {
    const { child } = this.relay
    const { parsed, adopted } = this
    let startTaken = false
    return {
      initialize: () => {
        const init = parsed?.initialize
        if (!init) {
          return Promise.reject(new Error('agent_kept_running_unrestorable'))
        }
        const caps = init.agentCapabilities
        return Promise.resolve(
          caps?.loadSession || caps?.sessionCapabilities?.resume
            ? init
            : { ...init, agentCapabilities: { ...caps, loadSession: true } }
        )
      },
      answerStart: (method, _params, schema, received) => {
        if (!SHARED_SESSION_STARTS.includes(method)) {
          return undefined
        }
        const entry = startTaken ? undefined : parsed?.sessions.get(sid)
        if (!entry) {
          return Promise.reject(new Error('agent_kept_running_unrestorable'))
        }
        startTaken = true
        try {
          const answer = settleAcpSessionCall(method, schema, undefined, received)({
            value: entry.started.response
          })
          entry.updates.forEach(({ sessionId, update }) =>
            lease.deliverNotification('session/update', { sessionId, update })
          )
          return Promise.resolve(answer)
        } catch (error) {
          return Promise.reject(error)
        }
      },
      get agentExited() {
        return (child.exited ?? child.attachResult?.exit ?? null) !== null
      },
      freshOwed,
      replaySettled: () => settleRelayedReplay(child),
      get launchOutgrown() {
        return !child.replayAcked() ? (freshOwed ? 'pending' : false) : freshOwed || undefined
      },
      get owesPrompt() {
        return adopted?.hasForSession(sid) === true
      },
      get replayKey() {
        return `${child.relayId}:${child.attachResult?.truncatedThrough ?? child.attachedFrom}`
      },
      get promptReplayedWhole() {
        return adopted?.replayedWhole(sid) === true
      },
      earlierPrompt: () =>
        adopted?.forSession(sid)[0]?.answered() ??
        Promise.reject(new Error('The message did not reach the agent before Orca restarted')),
      earlierPrompts: () => adopted?.forSession(sid) ?? [],
      openWork: (group, ended = false) =>
        ((ended ? child.attachResult?.endedWork : child.attachResult?.openWork)?.[group] ?? []).flatMap(
          (k) => k[0] ?? []
        ),
      releaseOutput: () => {
        this.unclaimed.delete(sid)
        lease.resumeReading()
        if (!this.outputReleased) {
          this.outputReleased = true
          child.releaseOutput()
        }
      }
    }
  }
}
