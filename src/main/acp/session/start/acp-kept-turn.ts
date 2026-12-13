import { guidanceText } from '../../turns/acp-guide-admission'
import { awaitAcpTurnEnd } from '../../turns/acp-structured-stop'
import { providerTimelineTurnKeyPart } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import { ACP_PROMPT_TURN_PREFIX, acpTurnEndEvents } from '../../timeline/acp-prompt-turns'
import {
  isStructuredAgentSessionCommandTurnId,
  structuredAgentSessionCommandTurn
} from '../../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import type { StructuredAgentSessionCommandRun } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { PromptResponse } from '../../generated/acp-protocol.generated'
import {
  ACP_STOP_GRACE_MS,
  ACP_OPTION_WRITE_TIMEOUT_MS,
  type AcpStructuredSessionAdapterDeps
} from '../acp-structured-session-adapter-deps'
import {
  acpDeferredPermissionHooks,
  applyAcpPermissionModeWithDeferral
} from '../../options/acp-deferred-permission-mode'
import { carryKeptAcpBackgroundWork } from './acp-kept-background-work'
import { bindKeptAcpPrompts } from './acp-kept-prompt-binding'
import { probeAcpChildStops } from '../../turns/acp-structured-child-stop'
import { assertAcpStartingSession, type AcpStructuredChild } from '../children/acp-structured-child'

/** The translator's turn from the journal's spelling of its id; null for host turns and for ids
 *  too long to have been kept whole. */
function providerTurn(turnId: string): string | null {
  const part = providerTimelineTurnKeyPart(turnId)
  if (part === null || part.includes('#')) {
    return null
  }
  try {
    return decodeURIComponent(part)
  } catch {
    return null
  }
}

/** The message that opened a chat's running prompt turn; null for other turns. */
function promptClientMessageId(turn: string | null): string | null {
  return turn?.startsWith(ACP_PROMPT_TURN_PREFIX) ? turn.slice(ACP_PROMPT_TURN_PREFIX.length) : null
}

/** The host's `/compact` turn as it saved it, so the compaction's answer settles it as usual. */
async function savedCommandRun(
  child: AcpStructuredChild,
  turnId: string
): Promise<StructuredAgentSessionCommandRun | null> {
  const clientMessageId = turnId.slice('compact:'.length)
  const turn = structuredAgentSessionCommandTurn(clientMessageId)
  const saved = await child.events
    ?.journalHistory?.()
    ?.readInOrder((reads) => reads.itemDetail(turn.itemId))
    .catch(() => null)
  const running = saved?.body
  return running?.kind === 'turn' && running.state === 'running'
    ? {
        clientMessageId,
        turnId: turn.turnId,
        identity: turn.identity,
        resultIdentity: turn.resultIdentity,
        running
      }
    : null
}

/**
 * After a kept agent's chat opened: the prompt or `/compact` turn the earlier app left running
 * carries on (the agent's answer to that prompt ends it), then the output held since the last ack is let through in order.
 */
export async function carryOnKeptAcpAgent<Opened>(
  opened: Opened,
  child: AcpStructuredChild,
  deps: Pick<
    AcpStructuredSessionAdapterDeps,
    'keptWork' | 'spec' | 'stopGraceMs' | 'optionWriteTimeoutMs' | 'logger' | 'onEvent'
  >,
  signal: AbortSignal
): Promise<Opened> {
  const { kept } = child.connection
  if (!kept) {
    return opened
  }
  const work =
    (await deps.keptWork?.(child.sessionId).catch((error: unknown) => {
      if (kept.guidePair) {
        throw error
      }
      return null
    })) ?? null
  const turnId = work?.turnId ?? null
  const turn = turnId === null ? null : providerTurn(turnId)
  assertAcpStartingSession(child, () => signal.aborted)
  // Before any turn opens here: these calls belong to turns that already ended.
  await carryKeptAcpBackgroundWork(child, deps.spec.agent)
  // The agent runs the mode it had when the last app let go; the chat's own, picked since, is
  // written live as a pick on a running chat is, without holding the reattach.
  if (child.spec.permissionModeConfig && child.permission !== 'own' && !kept.agentExited) {
    const timeoutMs = deps.optionWriteTimeoutMs ?? ACP_OPTION_WRITE_TIMEOUT_MS
    void applyAcpPermissionModeWithDeferral(
      child,
      child.permission,
      { timeoutMs },
      acpDeferredPermissionHooks(child, deps)
    ).catch((error: unknown) =>
      deps.logger?.warn('writing the chat\u2019s mode to a kept agent failed', {
        scope: 'kept-permission',
        sessionId: child.sessionId,
        error
      })
    )
  }
  const command =
    turnId !== null && isStructuredAgentSessionCommandTurnId(turnId)
      ? await savedCommandRun(child, turnId)
      : null
  assertAcpStartingSession(child, () => signal.aborted)
  // A prompt the agent still owes with no turn saved yet (the earlier app quit before the agent
  // began it) carries on as the send it was.
  const unopened = turnId === null && kept.owesPrompt ? (work?.unansweredSendId ?? null) : null
  const clientMessageId = command?.clientMessageId ?? unopened ?? promptClientMessageId(turn)
  const pair = kept.guidePair
  if (pair && child.turns && child.lane && child.spec.dialect.textGuidanceCommand) {
    const saved = await child.events
      ?.journalHistory?.()
      ?.readInOrder((reads) =>
        reads.input({ kind: 'guide-pair', clientMessageId: pair.clientMessageId })
      )
    assertAcpStartingSession(child, () => signal.aborted)
    const marker = saved?.marker
    const text = saved?.body && guidanceText(saved.body, child.spec.dialect.withheldCommands ?? [])
    const primary = turnId === marker?.primaryTurnId
    const opened = promptClientMessageId(turn) === pair.clientMessageId
    const pending =
      saved?.submission?.dispatchState === 'pending' ||
      saved?.submission?.dispatchState === 'unknown'
    // A retained acknowledgment before the committed primary boundary needs no output history.
    const { gAnswerSeq } = pair
    const ackOnly =
      pending &&
      !primary &&
      !opened &&
      gAnswerSeq !== undefined &&
      pair.pAnswerSeq !== undefined &&
      gAnswerSeq <= pair.pAnswerSeq
    const prompts = kept.earlierPrompts?.() ?? []
    const p = prompts.find((prompt) => prompt.id === pair.p)
    const g = prompts.find((prompt) => prompt.id === pair.g)
    if (
      !marker ||
      !text ||
      marker.relayId !== pair.relayId ||
      marker.providerSessionId !== pair.sessionId ||
      child.lane.translator.providerSessionId !== pair.sessionId ||
      marker.primaryRpcId !== pair.p ||
      marker.guideRpcId !== pair.g ||
      (primary && (!p || marker.primaryClientMessageId !== clientMessageId)) ||
      (!primary &&
        ((turnId !== null && !opened) || pair.pAnswerSeq === undefined || !kept.cutPrimary)) ||
      (pending && !g) ||
      (ackOnly
        ? gAnswerSeq <= Math.max(pair.from, pair.truncated ?? 0)
        : (pair.truncated ?? 0) > pair.from) ||
      [pair.pAnswerSeq, pair.gAnswerSeq].some((seq) => seq !== undefined && seq > pair.through)
    ) {
      throw new Error('Cannot prove guidance replay boundary')
    }
    if (marker.stop) {
      child.turns.restoreGuideStop(marker.stop)
    }
    if (primary && p) {
      child.turns.adoptEarlier(
        marker.primaryClientMessageId,
        p.answered,
        undefined,
        true,
        p.whole ? undefined : kept.replayKey
      )
      child.turns.bindPrimary(pair.p)
    } else {
      kept.cutPrimary?.()
    }
    if (pending && g) {
      child.turns.adoptGuide(
        pair.clientMessageId,
        text,
        g.answered,
        opened,
        g.whole ? undefined : kept.replayKey,
        ackOnly
      )
    }
    if (marker.stop && child.turns.running) {
      const session = {
        lane: child.lane,
        turns: child.turns,
        connection: child.connection,
        prompts: child.prompts
      }
      void child.connection.cancel().catch(() => undefined)
      void awaitAcpTurnEnd(
        session,
        marker.stop.stoppedAt,
        deps.stopGraceMs ?? ACP_STOP_GRACE_MS
      ).then(() => {
        if (session.turns.stopped && session.turns.running) {
          void session.connection.close()
        }
      })
    }
  } else if (clientMessageId !== null && child.turns && !child.turns.running) {
    if (command) {
      child.lane?.beginCommand(command)
    }
    const journaled = unopened === null
    // A prompt-steered dialect can have steers already on the wire behind the active prompt. The
    // newest prompts answer the newest sends, so each binds from the end; one left without a prompt
    // stays unbound.
    const steerIds = work?.unansweredSendIds?.filter((id) => id !== clientMessageId) ?? []
    const [activePrompt, ...steerPrompts] = bindKeptAcpPrompts(
      steerIds.length + 1,
      kept.earlierPrompts?.(steerIds.length + 1) ?? []
    )
    // Output is acked only past an open message's or call's start, so the replay rewrites each row
    // whole; a turn whose first lines were acked anyway (the daemon's cap) numbers rows anew.
    const whole = activePrompt?.whole ?? kept.promptReplayedWhole
    const renumber = journaled && !whole ? kept.replayKey : undefined
    const answered = (
      received?: (response: PromptResponse) => void,
      rejected?: (error: unknown) => void
    ) =>
      child.connection.earlierPrompt?.(work?.sentAt ?? undefined) ??
      activePrompt?.answered(received, rejected) ??
      kept.earlierPrompt()
    child.turns.adoptEarlier(clientMessageId, answered, command?.turnId, journaled, renumber)
    if (activePrompt?.id !== undefined && child.spec.dialect.textGuidanceCommand) {
      child.turns.bindPrimary(activePrompt.id)
    }
    for (const [index, steerId] of steerIds.entries()) {
      const prompt = steerPrompts[index]
      if (prompt) {
        child.turns.adoptEarlier(steerId, (received, rejected) =>
          prompt.answered(received, rejected)
        )
      }
    }
  } else {
    // A turn the agent began itself, which this run's translator doesn't know: it ends as the open
    // app ends one when the agent goes quiet, and the agent's further work opens a turn of its own.
    // One the agent names (Grok's background reports) stays open: its replay carries it on and ends it.
    const { lane } = child
    if (turn?.startsWith('agent:') && clientMessageId === null && lane) {
      const at = Date.now()
      lane.apply(
        acpTurnEndEvents(lane.translator.providerSessionId, turn, { stopReason: 'end_turn', at })
      )
    }
  }
  kept.releaseOutput()
  // Probed once output flows: a paused agent couldn't answer within the probe's deadline.
  void child.connection
    .initialize()
    .then((initialized) =>
      probeAcpChildStops(child.connection, deps.spec.dialect, initialized, true)
    )
    .then(
      (childStops) => {
        child.childStops = childStops
        child.lane?.restateChildStops()
      },
      () => undefined
    )
  return opened
}
