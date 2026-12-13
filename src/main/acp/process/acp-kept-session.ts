import { jsonRpcAnswerId } from '../../provider-relay/relayed-json-rpc-lines'
import type { z } from 'zod'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { settleRelayedReplay } from '../../provider-relay/relayed-provider-replay-settle'
import { settleAcpSessionCall } from '../protocol/acp-session-call'
import type { AcpPendingCalls } from '../transport/acp-pending-calls'
import {
  PromptResponseSchema,
  type InitializeResponse,
  type PromptResponse
} from '../generated/acp-protocol.generated'
import {
  acpKeptAgent,
  restorableAcpSession,
  type AcpKeptAgent,
  type AcpRelayedProcess
} from './acp-kept-agent'
import type { AcpRelayTurns } from './acp-relay-turns'
import type { KeptAcpAdoptedPrompt } from './acp-structured-connection'

const SESSION_STARTS = new Set(['session/new', 'session/load', 'session/resume'])
const initializedChildren = new WeakSet<RelayedProviderChild>()

type AdoptedEntry = {
  id: number
  promise: Promise<PromptResponse>
  settled?: { ok: true; value: PromptResponse } | { ok: false; error: unknown }
  onReceived?: (response: PromptResponse) => void
  onRejected?: (error: unknown) => void
  fail: (error: unknown) => void
  whole: boolean
}

/**
 * An ACP agent kept running under the terminal daemon from before this app started. It is
 * initialized and its session is live, so both are answered from what the daemon kept; a reload
 * would replay history and may replace the live session mid-turn.
 */
export class AcpKeptSession {
  private readonly kept: AcpKeptAgent
  private readonly child: RelayedProviderChild
  private readonly adopted: AdoptedEntry[] = []
  private startTaken = false
  private updatesTaken = false
  private owedFresh: boolean
  private onRelease?: () => void

  constructor(
    relayed: { child: RelayedProviderChild; turns: AcpRelayTurns; freshOwed?: boolean },
    private readonly calls: AcpPendingCalls,
    /** Delivers a kept state update as if the agent had just sent it. */
    private readonly notify: (method: string, params: unknown) => void,
    options?: { sessionId?: string; settleVia?: (run: () => void) => boolean }
  ) {
    const { child, turns } = relayed
    this.child = child
    this.owedFresh = relayed.freshOwed === true
    this.kept = acpKeptAgent(child, options?.sessionId)
    if (!initializedChildren.has(child)) {
      initializedChildren.add(child)
      child.kept.drop()
      calls.startAbove(this.kept.requestFloor)
    }
    const baseSettle = settleAcpSessionCall('session/prompt', PromptResponseSchema, undefined)
    for (const id of this.kept.earlierPromptIds) {
      const { promise, resolve, reject } = Promise.withResolvers<PromptResponse>()
      promise.catch(() => undefined)
      const finish = (outcome: NonNullable<AdoptedEntry['settled']>): void => {
        if (entry.settled) {
          return
        }
        entry.settled = outcome
        if (outcome.ok) {
          entry.onReceived?.(outcome.value)
          resolve(outcome.value)
        } else {
          entry.onRejected?.(outcome.error)
          reject(outcome.error)
        }
      }
      const entry: AdoptedEntry = {
        id,
        promise,
        fail: (error) => finish({ ok: false, error }),
        whole: this.kept.wholePromptIds.includes(id)
      }
      let sent = false
      const send = (outcome: NonNullable<AdoptedEntry['settled']>): void => {
        if (sent) {
          return
        }
        sent = true
        const run = () => finish(outcome)
        if (!options?.settleVia?.(run)) {
          run()
        }
      }
      void turns.track((onId) => {
        onId(id)
        void calls
          .adoptEarlier(id, 'session/prompt', (res) => {
            try {
              const value = baseSettle(res)
              send({ ok: true, value })
              return value
            } catch (error) {
              send({ ok: false, error })
              throw error
            }
          })
          .catch((error) => send({ ok: false, error }))
        return promise
      }, true)
      this.adopted.push(entry)
    }
  }

  /** The agent is initialized already; a second `initialize` is not part of the protocol. Its live
   *  session reopens here even when the agent can't reload sessions, so it says it can. */
  initialize(): Promise<InitializeResponse> {
    const { initialize } = this.kept
    if (!initialize) {
      return Promise.reject(new Error('agent_kept_running_unrestorable'))
    }
    const capabilities = initialize.agentCapabilities
    return Promise.resolve(
      capabilities?.loadSession || capabilities?.sessionCapabilities?.resume
        ? initialize
        : { ...initialize, agentCapabilities: { ...capabilities, loadSession: true } }
    )
  }

  takeKeptUpdates(sessionId: string): { method: string; params: unknown }[] {
    if (this.updatesTaken) {
      return []
    }
    this.updatesTaken = true
    const floor = this.kept.commandFloor
    if (floor !== undefined && floor > this.child.attachedFrom) {
      this.child.kept.filterReplay(floor, (_seq, line) => {
        const params = replayUpdate(line, sessionId)
        return params?.update?.sessionUpdate === 'available_commands_update'
      })
    }
    return this.kept.updates
      .filter(({ sessionId: updated }) => updated === undefined || updated === sessionId)
      .map(({ update }) => ({ method: 'session/update', params: { sessionId, update } }))
  }

  /** Session starts answer from the kept session, once, then its state since; never reaches the
   *  agent (a reload replays history and may replace the live session). Undefined: not a start. */
  answerStart<T>(
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
    received?: (response: T) => void
  ): Promise<T> | undefined {
    if (!SESSION_STARTS.has(method)) {
      return undefined
    }
    const sessionId =
      typeof params === 'object' && params !== null && 'sessionId' in params
        ? String(params.sessionId)
        : undefined
    const started = this.startTaken ? null : restorableAcpSession(this.kept, sessionId)
    if (!started) {
      return Promise.reject(new Error('agent_kept_running_unrestorable'))
    }
    this.startTaken = true
    try {
      const answer = settleAcpSessionCall(
        method,
        schema,
        undefined,
        received
      )({
        value: started.response
      })
      // Mode, config and commands changed since the start apply before anything new.
      for (const { method: m, params: p } of this.takeKeptUpdates(started.sessionId)) {
        this.notify(m, p)
      }
      return Promise.resolve(answer)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  /** The agent ended while no app was attached: only its output is left, so nothing is written to it. */
  get agentExited(): boolean {
    return (this.child.exited ?? this.child.attachResult?.exit ?? null) !== null
  }

  /** Reattached for a launch whose app-bound tools it lacks: the next send acquires afresh. */
  get freshOwed(): boolean {
    return this.owedFresh
  }

  markFreshOwed(): void {
    this.owedFresh = true
  }

  setOnRelease(fn: () => void): void {
    this.onRelease = fn
  }

  /** Acks the replay once the chat's reader took it, within a bound (see `settleRelayedReplay`). */
  replaySettled(): Promise<void> {
    return settleRelayedReplay(this.child)
  }

  /** See `StructuredAgentSessionAdapter.keptLaunchOutgrown`: until the replay is acked, an owed
   *  fresh agent is pending and nothing else may end it. */
  get launchOutgrown(): boolean | 'pending' | undefined {
    if (!this.child.replayAcked()) {
      return this.freshOwed ? 'pending' : false
    }
    return this.freshOwed || undefined
  }

  /** The earlier app's prompt is still owed, or answered in the held replay. */
  get owesPrompt(): boolean {
    return this.kept.earlierPromptId !== null
  }

  /** Names this replay's start: the daemon's cut, else the cursor, which the adopted prompt's floor
   *  holds until it is answered, so every attach in that prompt renumbers its messages alike. */
  get replayKey(): string {
    return `${this.child.relayId}:${this.child.attachResult?.truncatedThrough ?? this.child.attachedFrom}`
  }

  get guidePair() {
    const attach = this.child.attachResult
    const pair = attach?.guidePair
    if (
      !pair ||
      !attach ||
      !this.adopted.every((entry) => entry.id === pair.p || entry.id === pair.g) ||
      !this.adopted.length
    ) {
      return
    }
    return {
      ...pair,
      relayId: this.child.relayId,
      from: this.child.attachedFrom,
      through: attach.replayThroughSeq,
      truncated: attach.truncatedThrough
    }
  }
  cutPrimary(): void {
    const pair = this.guidePair
    if (!pair || pair.pAnswerSeq === undefined) {
      throw new Error('Missing primary boundary')
    }
    const primary = this.adopted.find((entry) => entry.id === pair.p)
    if (primary) {
      const error = new Error('Primary already settled')
      this.calls.abandon(pair.p, error)
      primary.fail(error)
    }
    if (pair.from >= pair.pAnswerSeq) {
      return
    }
    this.child.kept.filterReplay(pair.pAnswerSeq, (_seq, line) => {
      return jsonRpcAnswerId(line) === pair.p || !!replayUpdate(line, pair.sessionId)
    })
  }
  get promptReplayedWhole(): boolean {
    return this.kept.earlierPromptWhole
  }

  earlierPrompts(count?: number): readonly KeptAcpAdoptedPrompt[] {
    const entries = count === undefined ? this.adopted : this.adopted.slice(-count)
    return entries.map((entry) => ({
      id: entry.id,
      whole: entry.whole,
      answered: (received, rejected) => {
        if (entry.settled) {
          if (entry.settled.ok) {
            received?.(entry.settled.value)
          } else {
            rejected?.(entry.settled.error)
          }
        } else {
          entry.onReceived = received
          entry.onRejected = rejected
        }
        return entry.promise
      }
    }))
  }

  /** The answer to the earlier app's prompt, by its id; none listed means it never reached the
   *  agent (the earlier app quit before writing it), so its turn fails instead of hanging. */
  earlierPrompt(): Promise<PromptResponse> {
    return (
      this.adopted.at(-1)?.promise ??
      Promise.reject(new Error('The message did not reach the agent before Orca restarted'))
    )
  }

  rejectAdopted(error: Error): void {
    for (const entry of this.adopted) {
      this.calls.abandon(entry.id, error)
      entry.fail(error)
    }
  }

  /** Background work the daemon still counted open at this attach, or saw end while no app was
   *  attached (`ended`), by its first key part. */
  openWork(group: string, ended = false): string[] {
    const work = ended ? this.child.attachResult?.endedWork : this.child.attachResult?.openWork
    return (work?.[group] ?? []).flatMap((key) => key[0] ?? [])
  }

  /** True when the daemon did not carry a tracked open-work snapshot from the prior detach. */
  get openWorkUntracked(): boolean {
    const result = this.child.attachResult
    return !result?.openWork || result.openWorkTracked !== true || !('task' in result.openWork)
  }

  /** Lets the held output through once the chat can route it. */
  releaseOutput(): void {
    this.onRelease?.()
    this.child.releaseOutput()
  }
}

export function keptAcpSession(
  relayed: AcpRelayedProcess | undefined,
  calls: AcpPendingCalls,
  notify: (method: string, params: unknown) => void
): AcpKeptSession | null {
  return relayed?.reattached ? new AcpKeptSession(relayed, calls, notify) : null
}

function replayUpdate(line: string, sessionId: string) {
  try {
    const frame = JSON.parse(line)
    return frame?.method === 'session/update' && frame.params?.sessionId === sessionId
      ? frame.params
      : undefined
  } catch {
    return undefined
  }
}
