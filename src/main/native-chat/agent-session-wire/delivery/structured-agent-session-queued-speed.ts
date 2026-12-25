import { structuredAgentSessionDomainFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { queuedCardTurnOptions } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  CODEX_MESSAGE_CONTROL_KEYS,
  codexMessageInputOptions
} from '#shared/agent-session/options/codex-message-compiler'
import { refuseUnclassified } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { QUEUE_BATCH_BLOCK_COPY } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { queuedByPersonInOrca } from '../../agent-session-journal/queued-messages/queued-message-table'
import { assertUpdateAllowsSend } from '../termination/structured-agent-session-update-admission'
import { structuredAgentSessionChildAcceptsInput } from './structured-agent-session-input-readiness'
import { prepareQueuedSendDispatch } from './structured-agent-session-queued-send-pick'
import type { ConfirmedLiveTurn } from '../providers/structured-agent-session-dispatch-input'

type Send = Parameters<typeof prepareQueuedSendDispatch>[0]
type Decision = Awaited<ReturnType<typeof prepareQueuedSendDispatch>> & {
  liveTurn?: ConfirmedLiveTurn
}

function speed(tier?: string): 'fast' | 'standard' | undefined {
  if (tier === 'default') {
    return 'standard'
  }
  return tier === 'fast' || tier === 'priority' ? 'fast' : undefined
}

async function currentSpeedChoice({ context, sessionId, record, row, work }: Send) {
  const turnId = work.activeTurnId()
  const child = context.sessions.get(sessionId)?.child
  if (
    !turnId ||
    !child ||
    record?.provider !== 'codex' ||
    row.state !== 'waiting' ||
    !queuedByPersonInOrca(row) ||
    row.body.command ||
    work.hasActionablePrompt() ||
    (row.targetSelection && row.targetSelection.agent !== 'codex') ||
    (row.steerIntoTurnItemId && row.steerIntoTurnItemId !== work.activeTurn()?.item.itemId)
  ) {
    return
  }
  const options = queuedCardTurnOptions(row, context.deps.isProviderSwitchReleased?.(), record)
  if (
    !options ||
    !structuredAgentSessionChildAcceptsInput({
      child,
      work,
      stopping: await context.readStopping(sessionId),
      current: context.sessions.get(sessionId)?.child === child
    })
  ) {
    return
  }
  const binding = { sessionId, fence: child.fence, acquisitionGeneration: child.generation }
  const input = context.deps.adapter.captureMessageSteeringInputs?.(binding)
  if (input?.kind !== 'codex') {
    return
  }
  const { active, activeInput } = input.compiler
  const next = codexMessageInputOptions(options, activeInput, active)
  const { serviceTier } = activeInput
  const current = speed(serviceTier)
  const selected = speed(next.serviceTier)
  if (
    !serviceTier ||
    !current ||
    !selected ||
    current === selected ||
    (active.serviceTier !== undefined && speed(active.serviceTier) !== current) ||
    CODEX_MESSAGE_CONTROL_KEYS.some(
      (key) => key !== 'serviceTier' && next[key] !== activeInput[key]
    )
  ) {
    return
  }

  // Bind confirmation to a specific card, turn and provider child. Never trust a client tier.
  const key = structuredAgentSessionDomainFingerprint({
    domain: 'queued-codex-current-speed',
    sessionId,
    fields: {
      ...binding,
      turnId,
      messageId: row.messageId,
      fingerprint: row.fingerprint,
      holdReason: row.holdReason,
      options,
      activeInput,
      targetSelection: row.targetSelection
    }
  })
  const { fastMode: _fast, ...rest } = options
  const liveTurn = { turnId, child: { generation: child.generation, fence: child.fence } }
  return { liveTurn, offer: { current, key }, options: { ...rest, serviceTier } }
}

/** Ordinary Send now releases a held card on a settings mismatch. Ask before that write. */
export async function prepareQueuedSpeedSend(
  args: Send,
  currentSpeedKey?: string
): Promise<Decision> {
  if (currentSpeedKey === undefined) {
    if (args.row.holdReason !== null) {
      const held = await currentSpeedChoice(args)
      if (!held) {
        return prepareQueuedSendDispatch(args)
      }
      assertUpdateAllowsSend(args.context, args.sessionId, false)
      const refusal = refuseUnclassified(
        'agent_session_operation_invalid',
        QUEUE_BATCH_BLOCK_COPY.settings
      )
      return { kind: 'refused', refusal: { ...refusal, queuedSpeed: held.offer } }
    }
    const decision = await prepareQueuedSendDispatch(args)
    if (
      decision.kind !== 'refused' ||
      decision.refusal.code !== 'agent_session_operation_invalid' ||
      decision.refusal.message !== QUEUE_BATCH_BLOCK_COPY.settings
    ) {
      return decision
    }
    const choice = await currentSpeedChoice(args)
    if (!choice) {
      return decision
    }
    return { kind: 'refused', refusal: { ...decision.refusal, queuedSpeed: choice.offer } }
  }
  const choice = await currentSpeedChoice(args)
  if (!choice || choice.offer.key !== currentSpeedKey) {
    return {
      kind: 'refused',
      refusal: refuseUnclassified('agent_session_operation_invalid', QUEUE_BATCH_BLOCK_COPY.changed)
    }
  }
  return {
    kind: 'send',
    liveTurn: choice.liveTurn,
    options: choice.options,
    switchesAgent: false,
    targetSelection: args.row.targetSelection
  }
}
