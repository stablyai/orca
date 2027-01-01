import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import {
  refuseLiveInput,
  type StructuredAgentSessionDispatchInput
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { needsAcpInteractionMode } from '../options/acp-session-option-write'
import type { AcpStructuredSession } from './acp-structured-session-contract'
import * as childState from './children/acp-structured-child'
import type { AcpStructuredChild } from './children/acp-structured-child'

/** Tracks in-flight dispatch preparation so mail and boundary-drained follow-ups stay ordered. */
export class AcpSessionDispatchGates {
  private readonly preparingMail = new WeakMap<AcpStructuredSession, number>()
  private readonly preparingQueued = new WeakMap<AcpStructuredSession, number>()
  /** Sessions where a queue check actually observed preparation gating, needing a wake on release. */
  private readonly gated = new WeakSet<AcpStructuredSession>()

  async track<T>(
    session: AcpStructuredSession,
    input: StructuredAgentSessionDispatchInput,
    run: (mail: boolean) => Promise<T>
  ): Promise<T> {
    const mail = orchestrationMailNotice(input.body.from) !== null
    const map = mail ? this.preparingMail : this.preparingQueued
    map.set(session, (map.get(session) ?? 0) + 1)
    try {
      if (session.options.modes) {
        await waitForAcpInteractionMode(session.options, session.turns, input)
      }
      return await run(mail)
    } finally {
      const remaining = (map.get(session) ?? 1) - 1
      map.set(session, remaining)
      if (
        remaining === 0 &&
        !this.isPreparing(session) &&
        this.gated.delete(session) &&
        !session.ended &&
        session.journalClosed === null
      ) {
        session.events?.publish({ queueOnly: true })
      }
    }
  }

  preparing(session: AcpStructuredSession): boolean {
    if (!this.isPreparing(session)) {
      return false
    }
    this.gated.add(session)
    return true
  }

  queueBoundaryState(session: AcpStructuredChild | undefined): 'drain' | 'hold' | undefined {
    if (!childState.isAcpReadySession(session)) {
      return undefined
    }
    // A turn the agent runs by itself may be followed by the next with no end between them, so a
    // waiting message goes now to an agent that makes room for it. Never past a running prompt,
    // which it would cancel.
    const ownTurn =
      session.options.dialect.makeRoomForPrompt &&
      !session.turns.running &&
      session.lane.openTurnId !== null
    const state = session.turns.queueBoundaryState ?? (ownTurn ? 'drain' : undefined)
    if (state === 'drain' && this.preparing(session)) {
      return 'hold'
    }
    return state
  }

  private isPreparing(session: AcpStructuredSession): boolean {
    return Boolean(this.preparingMail.get(session) || this.preparingQueued.get(session))
  }
}

/** A deferred session/set_mode belongs to a fresh prompt. A live batch cannot follow it there. */
export async function waitForAcpInteractionMode(
  options: AcpStructuredSession['options'],
  turns: Pick<
    AcpStructuredSession['turns'],
    'running' | 'whenIdle' | 'withdrawalEpoch' | 'withdrawnSince'
  >,
  input: Pick<StructuredAgentSessionDispatchInput, 'executionOptions' | 'liveTurnId' | 'signal'>
): Promise<void> {
  const mode = input.executionOptions?.interactionMode
  if (!mode || !needsAcpInteractionMode(options, mode)) {
    return
  }
  if (input.liveTurnId !== undefined) {
    refuseLiveInput()
  }
  if (turns.running) {
    const epoch = turns.withdrawalEpoch
    await turns.whenIdle(input.signal)
    input.signal?.throwIfAborted()
    if (turns.withdrawnSince(epoch)) {
      refuseLiveInput()
    }
  }
}
