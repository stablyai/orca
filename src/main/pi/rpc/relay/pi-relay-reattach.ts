import { randomUUID } from 'node:crypto'
import type { AgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  isStructuredAgentSessionCommandTurnId,
  structuredAgentSessionCommandTurn
} from '../../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import type { StructuredAgentSessionProviderOpenResult } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import { providerTimelineTurnKeyPart } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import { providerRelayRunOutlivesQuit } from '../../../provider-relay/app-provider-relays'
import { settleRelayedReplay } from '../../../provider-relay/relayed-provider-replay-settle'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import { piRpcProviderLink, type PiRpcResolvedLaunch } from '../launch/rpc-launch-resolution'
import { piModelOptionId } from '../options/rpc-model-options'
import {
  piRpcIdle,
  piRpcPromptReplySchema,
  piRpcStateSchema,
  type PiRpcState
} from '../rpc-protocol'
import { piRpcFailureFact } from '../prompts/rpc-provider-failure'
import type { PiRpcKeptWork, PiRpcSessionDeps } from '../rpc-session-contracts'
import { decodePiHistoryClaim } from '../history/rpc-history-journal-view'
import type { PiHistoryAnchor } from '../history/rpc-history-capture'
import type { PiRpcSession } from '../rpc-session'
import { feedKeptPiLines, type PiRelayedProcess } from './pi-relay-launch'
import { piRelayOpenWork } from './pi-relay-markers'

const REATTACH_GET_STATE_TIMEOUT_MS = 1_000

/** The frame being handled came from output spooled before this reattach. */
export function isPiRelayReplay(relayed: PiRelayedProcess | undefined): boolean {
  if (relayed?.reattached !== true) {
    return false
  }
  if (relayed.agentExited) {
    return true
  }
  const seq = relayed.child.stdout.relayRecords.seq?.() ?? null
  return seq !== null && seq <= (relayed.child.attachResult?.replayThroughSeq ?? 0)
}

export function piTurnEndEvents(
  active: string,
  stopped: boolean,
  failure?: AgentSessionFailureFact
): ProviderTimelineEvent[] {
  const out: ProviderTimelineEvent[] = []
  if (!stopped && failure) {
    // Older readers reject the entire failure if it has an unfamiliar key. Keep display metadata beside it.
    const { failedModel, ...reason } = failure
    const words = agentSessionFailureWords(reason, { agentName: 'Pi', surface: 'row' })
    const body = {
      kind: 'status' as const,
      tone: failure.kind === 'usageLimitReached' ? ('warning' as const) : ('error' as const),
      ...words,
      ...(failedModel ? { failedModel } : {})
    }
    out.push({ type: 'item.close', item: `error:${active}`, body })
  }
  const outcome = stopped ? 'cancellation' : failure ? 'failure' : 'success'
  const state = stopped ? 'interrupted' : 'completed'
  out.push({ type: 'turn.end', at: Date.now(), state, outcome })
  return out
}

export const piSessionKeptForQuit = (s: Pick<PiRpcSession, 'relayed' | 'openedLink'>): boolean =>
  s.relayed !== undefined &&
  (s.relayed.child.handedOff ||
    (providerRelayRunOutlivesQuit('relayed') && (s.openedLink !== null || s.relayed.reattached)))

export const piSessionRelayOpenWork = (
  s: PiRpcSession | undefined,
  rootWorking: boolean
): Record<string, string[][]> | null =>
  s
    ? piRelayOpenWork({
        turnRunning:
          (!s.turns.settlingTurn && (rootWorking || s.turns.working)) ||
          s.turns.compaction.running ||
          s.dialogs.hasPending,
        subagents: s.dialogs.liveSubagents(),
        commands: s.dialogs.liveCommands()
      })
    : null

export async function piSessionKeptOutgrown(
  s: PiRpcSession | undefined,
  outdated: boolean,
  owesWork: () => Promise<boolean>
): Promise<boolean | 'pending' | undefined> {
  const r = s?.openedLink && s.relayed?.reattached ? s.relayed : null
  if (!r) {
    return undefined
  }
  if (!r.freshOwed && !outdated) {
    return r.child.replayAcked() ? undefined : false
  }
  if (await owesWork()) {
    return false
  }
  await settleRelayedReplay(r.child)
  return r.child.replayAcked() ? r.freshOwed || undefined : r.freshOwed ? 'pending' : false
}

export function interpretReplayedPiPromptReply(
  frame: JsonlRpcRecord
): { settle: true; failure?: AgentSessionFailureFact } | null {
  const parsed = piRpcPromptReplySchema.safeParse(frame)
  if (!parsed.success) {
    return null
  }
  if (!parsed.data.success) {
    const msg = parsed.data.error ?? 'Pi rejected the prompt'
    return { settle: true, failure: piRpcFailureFact(msg, 'providerRejected') }
  }
  const { disposition, agentInvoked } = parsed.data.data ?? {}
  return disposition === 'handled' || agentInvoked === false ? { settle: true } : null
}

type ReattachHooks = {
  setState: (state: PiRpcState) => void
  setHistoryAnchor: (anchor: PiHistoryAnchor) => void
  assertLive: (signal: AbortSignal) => void
  isCurrent: () => boolean
  wait: <T>(promise: Promise<T>, signal: AbortSignal) => Promise<T>
  notSignedIn: () => Error
}

export async function reattachKeptPiSession(
  session: PiRpcSession,
  deps: PiRpcSessionDeps,
  launch: PiRpcResolvedLaunch,
  signal: AbortSignal,
  hooks: ReattachHooks
): Promise<StructuredAgentSessionProviderOpenResult> {
  const relayed = session.relayed!
  const { input, connection, dialogs, turns } = session
  const { assertLive, wait } = hooks
  assertLive(signal)
  const work = await wait(
    deps.keptWork?.(input.identity.sessionId).catch(() => null) ?? Promise.resolve(null),
    signal
  )
  assertLive(signal)
  const release = () => {
    feedKeptPiLines(relayed.child, (frame) => dialogs.receive(frame))
    return relayed.child.releaseOutput()
  }
  if (relayed.agentExited || relayed.child.exited !== null) {
    const prev = launch.previous
    if (!prev || prev.handle.transport !== 'jsonl-rpc' || prev.handle.agent !== 'pi') {
      throw new Error('agent_kept_running_unrestorable')
    }
    await adoptKeptTurn(session, work, signal, hooks, 'ended')
    assertLive(signal)
    void release()
    const base = { linkId: randomUUID(), origin: 'resumed' as const, mintedAtFence: input.fence }
    return { link: { ...prev, ...base, observedAt: Date.now() }, reportedOptions: {} }
  }
  const req = connection.request('get_state', {}, { timeoutMs: REATTACH_GET_STATE_TIMEOUT_MS })
  const state = piRpcStateSchema.parse(await wait(req, signal))
  assertLive(signal)
  if (state.model?.provider === 'unknown') {
    throw hooks.notSignedIn()
  }
  const sameFork = launch.forkFile === state.sessionFile
  relayed.freshOwed ||= sameFork
  const src = sameFork ? { ...launch, forkFile: undefined } : launch
  const base = piRpcProviderLink(src, state.sessionFile, input.fence, randomUUID(), Date.now())
  const prev = launch.previous?.handle
  const cursor = prev?.nativeId === state.sessionFile ? prev.resumeCursor : undefined
  const link = cursor ? { ...base, handle: { ...base.handle, resumeCursor: cursor } } : base
  const claim = decodePiHistoryClaim(cursor)
  void (claim && hooks.setHistoryAnchor({ entry: claim.entry }))
  hooks.setState(state)
  const active = !piRpcIdle(state)
  const mode = active ? undefined : 'idle'
  const adopted = await adoptKeptTurn(session, work, signal, hooks, mode, state.isCompacting)
  assertLive(signal)
  await wait(release(), signal)
  assertLive(signal)
  if (!active && adopted !== null) {
    await wait(settleRelayedReplay(relayed.child), signal)
    assertLive(signal)
    const settle = (ms = 250) => {
      if (connection.closed || !hooks.isCurrent() || !turns.working) {
        return
      }
      if (relayed.child.replayAcked()) {
        turns.interruptAdopted(adopted)
      } else if (ms <= 4_000) {
        const next = () =>
          void relayed.child.settle().then(
            () => settle(ms * 2),
            () => {}
          )
        setTimeout(next, ms).unref?.()
      }
    }
    settle()
  }
  const model = state.model ? piModelOptionId(state.model.provider, state.model.id) : ''
  const effort = state.thinkingLevel
  const confirmed = [...(model ? ['model'] : []), ...(effort ? ['effort'] : [])]
  return { link, reportedOptions: { model, ...(effort ? { effort } : {}), confirmed } }
}

async function adoptKeptTurn(
  session: PiRpcSession,
  work: PiRpcKeptWork | null,
  signal: AbortSignal,
  hooks: Pick<ReattachHooks, 'assertLive' | 'wait'>,
  mode?: 'idle' | 'ended',
  compacting = false
): Promise<string | null> {
  const turnId = work?.turnId ?? null
  if (turnId === null) {
    return null
  }
  let adopted: string | null = null
  if (isStructuredAgentSessionCommandTurnId(turnId)) {
    const clientMessageId = turnId.slice('compact:'.length)
    const turn = structuredAgentSessionCommandTurn(clientMessageId)
    const journal = session.input.events?.journalHistory?.()
    const read = journal?.readInOrder((r) => r.itemDetail(turn.itemId)).catch(() => null)
    const saved = await hooks.wait(read ?? Promise.resolve(null), signal)
    hooks.assertLive(signal)
    if (saved?.body?.kind === 'turn' && saved.body.state === 'running') {
      session.turns.beginCommand({ clientMessageId, ...turn, running: saved.body })
      adopted = session.turns.markAdopted(turn.turnId, mode)
    }
  } else {
    const part = providerTimelineTurnKeyPart(turnId)
    let providerTurn: string | null = null
    try {
      providerTurn = part && !part.includes('#') ? decodeURIComponent(part) : null
    } catch {
      providerTurn = null
    }
    const userItem = work?.userItemId ?? work?.turnItemId ?? turnId
    const at = work?.startedAt ?? Date.now()
    if (providerTurn && session.lane.adoptTurn(providerTurn, userItem, at)) {
      adopted = session.turns.markAdopted(providerTurn, mode)
    }
  }
  if (adopted !== null && compacting && !session.turns.compaction.running) {
    session.lane.apply(session.turns.compaction.start())
  }
  return adopted
}
