import { createLegacyPrerequisites } from './structured-agent-session-launch-prerequisites'
import type { LegacyPrerequisites } from './structured-agent-session-launch-prerequisites'
import { useSyncExternalStore } from 'react'
import { acceptedStructuredSessionSelectionOutcome } from '../../../../../shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import { structuredSessionSelectionController } from '../options/structured-agent-session-selection-controller'
import { structuredAgentSessionOptionPicks } from '../../../../../shared/agent-session/options/structured-agent-session-options'
import type { StructuredAgentSessionOptionState } from '../../../../../shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionModelOffers } from '../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  getStructuredLaunchStateBySessionId,
  subscribeStructuredAgentLaunchStatus,
  type StructuredLaunchState
} from './structured-agent-session-launch-state-store'

import {
  agentSessionRefusalFailure,
  agentSessionThrownFailure
} from '../../../../../shared/agent-session/failures/agent-session-write-failure'
import type { AgentSessionWriteFailure } from '../../../../../shared/agent-session/failures/agent-session-write-failure'
import type {
  SelectionOperation,
  SelectionOutcome
} from '../../../../../shared/agent-session/options/selection/structured-agent-session-selection-operations'
import type {
  AgentSessionMutationResult,
  AgentSessionOptionResult
} from '../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentLaunchReceipt } from './structured-agent-session-launch-recovery'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentSessionLaunchIntent } from './structured-agent-session-launch-intent'

/** The options a launch starts with, replaced whole so readers can compare by identity. */
export type StructuredLaunchSelection = {
  /** Agent this launch seed belongs to; prevents applying an outgoing agent's seed after a harness switch. */
  agent?: string
  /** The immutable create seed, until a queried host answer replaces it. */
  seed?: Readonly<Record<string, string>>
  /** Immutable action input, separate from later picker operations. */
  explicit?: Readonly<Record<string, string>>
  /** A paired server has not yet said what create seeds, so nothing can be picked against it. */
  seedPending?: true
}

export function initialStructuredLaunchSelection(
  intent: StructuredAgentSessionLaunchIntent
): StructuredLaunchSelection {
  if (intent.params.forkFrom) {
    return {}
  }
  return {
    agent: intent.params.agent,
    seed: intent.seedOptions,
    ...(intent.explicitLaunchOptions ? { explicit: intent.explicitLaunchOptions } : {}),
    ...(intent.target.kind !== 'local' && !intent.seedOptions ? { seedPending: true } : {})
  }
}

const launchControllers = new WeakMap<
  StructuredLaunchState,
  ReturnType<typeof structuredSessionSelectionController>
>()
export const structuredLaunchSelectionController = (state: StructuredLaunchState) => {
  let controller = launchControllers.get(state)
  if (!controller) {
    controller = structuredSessionSelectionController(
      state.intent.target,
      state.intent.sessionId,
      state.intent.agent
    )
    launchControllers.set(state, controller)
  }
  return controller
}
const selectionController = structuredLaunchSelectionController
const receipts = new WeakMap<StructuredLaunchState, StructuredAgentLaunchReceipt>()
/** Create and the attached view read the same finite operation overlay. */
export function structuredLaunchOptionOverlay(
  state: StructuredLaunchState
): Record<string, string> {
  return selectionController(state).overlay()
}

/** Hold picks only before publication; published/missing launches use the normal session option path. */
export function holdStructuredAgentSessionLaunchOption(
  sessionId: string,
  id: string,
  encoded: string,
  /** The picker's list, under which a model pick keeps only the held values the model offers. */
  picker?: StructuredAgentSessionOptionState,
  /** The chat's own pick, never remembered as the person's preference. */
  unremembered?: true
): Promise<SelectionOutcome> | null {
  const state = getStructuredLaunchStateBySessionId(sessionId)
  if (!state || state.cancelled || state.callers.outcome === 'published') {
    return null
  }
  if (state.selection.seedPending) {
    return null
  }
  // A resumed conversation already has turns: its value picks keep the remembered new-chat model.
  const pick = picker
    ? structuredAgentSessionOptionPicks(
        picker,
        { [id]: encoded },
        state.intent.params.resumeFrom !== undefined
      )[0]
    : undefined
  const model = unremembered
    ? null
    : picker
      ? (pick?.modelId ?? null)
      : (state.selection.seed?.model ?? null)
  const operation = selectionController(state).issue(
    id,
    encoded,
    model,
    id === 'model' && picker ? structuredAgentSessionModelOffers(picker, encoded) : undefined,
    undefined,
    pick?.adoptModelAsLaunchDefault === false ? false : undefined
  )
  const receipt = receipts.get(state)
  if (receipt) {
    void applyStructuredLaunchHeldOptions(state, receipt, false)
  }
  return operation.result
}

export async function setStructuredSessionSelectionOption(
  target: RuntimeClientTarget,
  sessionId: string,
  fence: number,
  key: string,
  value: string,
  options: { expectedEnvironmentPairingRevision?: number } = {}
): Promise<SelectionOutcome> {
  const fields = { key, value }
  try {
    const result = await callStructuredAgentSession<
      AgentSessionMutationResult<AgentSessionOptionResult>
    >(
      target,
      'agentSession.setOption',
      {
        envelope: {
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(createBrowserUuid),
          expectedRuntimeFence: fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.setOption',
            sessionId,
            fields
          })
        },
        ...fields
      },
      options
    )
    return result.ok
      ? acceptedStructuredSessionSelectionOutcome(fields, result.value.options)
      : { kind: 'refused', failure: agentSessionRefusalFailure(result.refusal) }
  } catch (error) {
    const failure = agentSessionThrownFailure(
      error,
      error instanceof RuntimeRpcCallError ? error.code : undefined
    )
    return failure.kind === 'unconfirmed'
      ? { kind: 'unknown', failure }
      : { kind: 'refused', failure }
  }
}

const prerequisites = new WeakMap<StructuredLaunchState, LegacyPrerequisites>()

/** One action decision per create attempt; picker settlement still belongs to its controller. */
export async function applyStructuredLaunchExplicitOptions(
  state: StructuredLaunchState,
  receipt: StructuredAgentLaunchReceipt
): Promise<StructuredAgentLaunchReceipt> {
  let phase = prerequisites.get(state)
  if (!phase || phase.intent !== state.intent) {
    const controller = selectionController(state)
    const intent = state.intent
    phase = createLegacyPrerequisites(
      state,
      controller,
      (key, value) =>
        controller.request((options) =>
          setStructuredSessionSelectionOption(
            intent.target,
            receipt.sessionId,
            receipt.fence,
            key,
            value,
            options
          )
        ),
      () => {
        void applyStructuredLaunchHeldOptions(state, receipt, false)
      }
    )
    prerequisites.set(state, phase)
    receipts.set(state, receipt)
    phase.advance?.()
  }
  const failure = await phase.decision
  return failure ? { ...receipt, configurationFailure: failure } : receipt
}

const createHeld = new WeakMap<StructuredLaunchState, readonly SelectionOperation[]>()

/** Freeze identities, so a later equal-valued choice is a distinct operation. */
export function holdStructuredLaunchCreatePicks(state: StructuredLaunchState): void {
  createHeld.set(state, selectionController(state).freeze(createHeld.get(state)))
}

export function settleStructuredLaunchCreateOptions(
  state: StructuredLaunchState,
  outcome: SelectionOutcome
): void {
  for (const operation of createHeld.get(state) ?? []) {
    selectionController(state).settle(operation, outcome)
  }
  createHeld.delete(state)
}

/** All desktop senders enroll launch prerequisites before the actual operation request. */
export function flushStructuredSessionSelectionOptions(
  target: RuntimeClientTarget,
  sessionId: string,
  fence: number,
  controller: ReturnType<typeof structuredSessionSelectionController>
): Promise<AgentSessionWriteFailure | undefined> | undefined {
  const state = getStructuredLaunchStateBySessionId(sessionId)
  const phase =
    state && launchControllers.get(state) === controller ? prerequisites.get(state) : undefined
  if (phase?.advance && phase.intent === state?.intent) {
    phase.advance()
    return phase.decision
  }
  controller.flush((operation) =>
    controller.request((options) =>
      setStructuredSessionSelectionOption(
        target,
        sessionId,
        fence,
        operation.key,
        operation.value,
        options
      )
    )
  )
  return undefined
}

/** Enqueue the current batch before attachment; later picks use this same ordered sender. */
export async function applyStructuredLaunchHeldOptions(
  state: StructuredLaunchState,
  receipt: StructuredAgentLaunchReceipt,
  waitForDrain = true
): Promise<StructuredAgentLaunchReceipt> {
  receipts.set(state, receipt)
  const controller = selectionController(state)
  const decision = flushStructuredSessionSelectionOptions(
    state.intent.target,
    receipt.sessionId,
    receipt.fence,
    controller
  )
  if (waitForDrain) {
    if (decision) {
      const failure = await decision
      return failure ? { ...receipt, configurationFailure: failure } : receipt
    }
    await controller.drain()
  }
  return receipt
}

export function getStructuredAgentSessionLaunchSelection(
  sessionId: string
): StructuredLaunchSelection | null {
  return getStructuredLaunchStateBySessionId(sessionId)?.selection ?? null
}

/** The launch's selection while it is in the registry; null before and after. */
export function useStructuredAgentSessionLaunchSelection(
  sessionId: string
): StructuredLaunchSelection | null {
  return useSyncExternalStore(
    subscribeStructuredAgentLaunchStatus,
    () => getStructuredAgentSessionLaunchSelection(sessionId),
    () => null
  )
}
