import {
  RELAY_CUT_KEYS_MAX,
  RELAY_CUT_KEYS_OVERFLOW
} from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayAckFloor } from '../../provider-relay/relayed-provider-output'
import { jsonRpcAnswerId } from '../../provider-relay/relayed-json-rpc-lines'
import { AcpRelayAckFloor, type AcpInheritedCut } from './acp-relay-ack-floor'
import { AcpRelayItemContinuation } from './acp-relay-item-continuation'
import { acpSessionUpdateFields } from './acp-session-update-fields'
import type { AcpUpdateNormalization } from '../acp-dialects/acp-update-normalization-dialect'
import { isPlainRecord } from '../../../shared/validation/plain-record'

/**
 * A relayed ACP agent's prompt turns, as the app sends, adopts and settles its prompts, read by
 * each attach's ack floor. A prompt's end that a newer prompt already superseded changes nothing.
 */
export class AcpRelayTurns {
  private activeCount = 0
  private current: AcpRelayAckFloor | null = null
  /** Running prompts' request ids (more than one while a prompt-steered turn overlaps). */
  private readonly promptIds = new Set<number>()
  /** Told when no turn running at an attach can resume: the agent answered a prompt. One it refused
   *  may be refused for that turn's sake, and an agent turn's end or a send is only the app's. */
  onAgentTurnOver: (() => void) | null = null
  /** Optional hook notified when a prompt request id starts or ends tracking. */
  onPromptId: ((id: number, active: boolean) => void) | null = null

  constructor(private readonly readUpdate = acpSessionUpdateFields) {}

  get active(): boolean {
    return this.activeCount > 0
  }

  /** A fresh floor for each attach, holding a prompt that runs across it. */
  readonly ackFloor = (): AcpRelayAckFloor => {
    this.current = new AcpRelayAckFloor(this.activeCount > 0)
    this.current.readUpdate = this.readUpdate
    if (this.activeCount > 0 && this.promptIds.size > 0) {
      this.current.promptIds = this.promptIds
    }
    return this.current
  }

  /** A prompt sent by `send` (or an earlier app's one, `adopted`) runs until its answer or failure;
   *  `send` names its request id, so the floor knows the answer line that ends it. */
  track<T>(send: (onId: (id: number) => void) => Promise<T>, adopted = false): Promise<T> {
    const first = this.activeCount === 0
    this.activeCount += 1
    if (first) {
      this.current?.startTurn(adopted)
    }
    let ended = false
    let myId: number | null = null
    const end = (answers: boolean): void => {
      if (ended) {
        return
      }
      ended = true
      if (myId !== null) {
        this.promptIds.delete(myId)
        this.onPromptId?.(myId, false)
      }
      this.activeCount = Math.max(0, this.activeCount - 1)
      if (this.activeCount === 0) {
        this.promptIds.clear()
        if (this.current) {
          this.current.promptIds = null
        }
        this.current?.endTurn(true, answers)
        if (answers) {
          this.onAgentTurnOver?.()
        }
      }
    }
    const answered = send((id) => {
      if (!ended) {
        myId = id
        this.promptIds.add(id)
        this.onPromptId?.(id, true)
        if (this.current) {
          this.current.promptIds = this.promptIds
        }
      }
    })
    void answered.then(
      () => end(true),
      () => end(false)
    )
    return answered
  }

  /** Cuts an earlier attach named, for this attach's floor (see `inheritCuts`). */
  readonly inheritCuts = (
    cuts: readonly AcpInheritedCut[],
    overflow: boolean,
    savedThrough: number,
    openChildren?: readonly string[]
  ): void => this.current?.inheritCuts(cuts, overflow, savedThrough, openChildren)

  /** The agent's own turn ended (it has no prompt to answer): its messages no longer hold acks,
   *  so a reattach doesn't replay them into a turn of their own again. */
  readonly agentTurnEnded = (): void => {
    if (this.activeCount === 0) {
      this.current?.endAgentTurn()
    }
  }

  /** Every session update's params the connection parsed: a call's final status lets the floor
   *  past it. Acks follow the save barrier, so the parse is in before the floor is next read. */
  observeSessionUpdate(params: unknown): void {
    const update = isPlainRecord(params) ? params.update : undefined
    if (
      isPlainRecord(update) &&
      (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
      (update.status === 'completed' || update.status === 'failed') &&
      typeof update.toolCallId === 'string'
    ) {
      this.current?.endCall(update.toolCallId)
    }
  }
}

/** One relayed agent's ack floors and its replay continuation, wired so each attach's floor
 *  carries on the cuts the last one named. `rowId`: the dialect's `messageRowId`. */
export function acpRelayFloors(
  childSessions: boolean,
  rowId?: AcpUpdateNormalization['messageRowId']
) {
  const readUpdate = (line: string) => acpSessionUpdateFields(line, rowId)
  const turns = new AcpRelayTurns(readUpdate)
  const continuation = new AcpRelayItemContinuation(childSessions, turns.inheritCuts, readUpdate)
  turns.onAgentTurnOver = () => continuation.agentTurnEnded()
  const ackFloor = () => {
    continuation.reset()
    return turns.ackFloor()
  }
  return { turns, continuation, ackFloor }
}

/** Per-session ack floors for one shared ACP relay: floor is the minimum of session floors only. */
export function acpRelayFloorsBySession(childSessions: boolean) {
  const bySession = new Map<string, AcpRelayTurns>()
  const floors = new Map<string, AcpRelayAckFloor>()
  const promptSession = new Map<number, string>()
  let attached = false
  let wakeAck: (() => void) | null = null

  const ensureFloor = (sid: string, turns: AcpRelayTurns): AcpRelayAckFloor => {
    let floor = floors.get(sid)
    if (!floor) {
      floor = turns.ackFloor()
      if (wakeAck) {
        floor.wake(wakeAck)
      }
      floors.set(sid, floor)
    }
    return floor
  }
  const turnsFor = (sid: string): AcpRelayTurns => {
    let turns = bySession.get(sid)
    if (!turns) {
      turns = new AcpRelayTurns()
      turns.onPromptId = (id, active) => {
        if (active) {
          promptSession.set(id, sid)
        } else if (promptSession.get(id) === sid) {
          promptSession.delete(id)
        }
      }
      turns.onAgentTurnOver = () => {
        if (![...bySession.values()].some((entry) => entry.active)) {
          continuation.agentTurnEnded()
        }
      }
      bySession.set(sid, turns)
      if (attached) {
        ensureFloor(sid, turns)
      }
    }
    return turns
  }
  const continuation = new AcpRelayItemContinuation(
    childSessions,
    (cuts, overflow, saved, kids) => {
      const grouped = new Map<string, AcpInheritedCut[]>()
      for (const cut of cuts) {
        grouped.set(cut.session, [...(grouped.get(cut.session) ?? []), cut])
      }
      for (const [sid, list] of grouped) {
        turnsFor(sid).inheritCuts(list, overflow, saved, kids)
      }
      if (overflow) {
        for (const [sid, turns] of bySession) {
          if (!grouped.has(sid)) {
            turns.inheritCuts([], true, saved, kids)
          }
        }
      }
    }
  )
  const ackFloor = (): ProviderRelayAckFloor => {
    continuation.reset()
    attached = true
    floors.clear()
    for (const [sid, turns] of bySession) {
      ensureFloor(sid, turns)
    }
    return {
      namesEveryAck: true,
      keepsHeldReplay: true,
      observe(seq, line) {
        const update = acpSessionUpdateFields(line)
        if (update?.sessionId) {
          floors.get(update.sessionId)?.observe(seq, line)
          return
        }
        const id = !update ? jsonRpcAnswerId(line) : null
        const sid = typeof id === 'number' ? promptSession.get(id) : undefined
        if (sid) {
          floors.get(sid)?.observe(seq, line)
        }
      },
      floor(through) {
        const vals = [...floors.values()]
          .map((f) => f.floor(through))
          .filter((v): v is number => v !== null)
        return vals.length > 0 ? Math.min(...vals) : null
      },
      released: (seq) => floors.forEach((f) => f.released(seq)),
      tookCut: () => [...floors.values()].some((f) => f.tookCut()),
      cutKeys: (through) => {
        const keys = new Set<string>()
        let overflow = false
        for (const floor of floors.values()) {
          for (const key of floor.cutKeys(through)) {
            if (key === RELAY_CUT_KEYS_OVERFLOW) {
              overflow = true
            } else {
              keys.add(key)
            }
          }
        }
        if (!overflow && keys.size <= RELAY_CUT_KEYS_MAX) {
          return [...keys]
        }
        return [...[...keys].slice(0, RELAY_CUT_KEYS_MAX - 1), RELAY_CUT_KEYS_OVERFLOW]
      },
      wake: (ack) => {
        wakeAck = ack
        floors.forEach((f) => f.wake(ack))
      }
    }
  }
  const dropSession = (sid: string): void => {
    bySession.delete(sid)
    floors.delete(sid)
    for (const [id, owner] of promptSession) {
      if (owner === sid) {
        promptSession.delete(id)
      }
    }
    wakeAck?.()
  }
  return {
    turnsFor,
    ackFloor,
    continuation,
    dropSession,
    promptSession,
    hasActive: () => [...bySession.values()].some((entry) => entry.active),
    triggerAck: () => wakeAck?.()
  }
}
