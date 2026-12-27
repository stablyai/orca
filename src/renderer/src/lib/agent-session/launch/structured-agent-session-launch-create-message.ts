import { structuredAgentSessionDescribedModel } from '#shared/agent-session/options/view/structured-agent-session-option-snapshot'
import { codexLaunchOptions } from '#shared/native-chat/input/session-options/codex-chat-speed'
import { StructuredAgentSessionCreateUnknownOutcomeError } from './structured-agent-session-launch-errors'
import {
  structuredLaunchCompatibleOptions,
  structuredLaunchRequestedOptions
} from '../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { structuredAgentSessionCreateFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { StructuredAgentSessionCreateParams } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  type StructuredLaunchState,
  notifyStructuredLaunchListeners
} from './structured-agent-session-launch-state-store'
import {
  prepareStructuredLaunchPromptForCreate,
  hasStagedStructuredLaunchPrompt,
  issueStructuredLaunchPromptForCreate,
  prepareLegacyStructuredLaunchPrompts
} from './structured-agent-session-staged-prompt'
import type { StructuredAgentLaunchReceipt } from './structured-agent-session-launch-recovery'
import {
  structuredAgentSessionMessageSelection,
  codexStandardOverride,
  structuredAgentSessionShownSnapshot,
  structuredAgentSessionOptionView,
  structuredAgentSessionSendSelection
} from '../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { firstFrameOptionState } from '@/lib/agent-session/options/structured-agent-session-option-first-frame'
import {
  applyStructuredLaunchHeldOptions,
  applyStructuredLaunchExplicitOptions,
  holdStructuredLaunchCreatePicks,
  structuredLaunchOptionOverlay,
  settleStructuredLaunchCreateOptions
} from './structured-agent-session-launch-options'
import { structuredAgentSessionOwnValue } from '../../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'

/** Freeze what create carries once; later evidence must join this exact input.
 *  `hostTakesExplicitOptions`: the host advertises the create options-mode capability. */
export function prepareStructuredLaunchCreateMessage(
  state: StructuredLaunchState,
  hostTakesExplicitOptions: boolean
): void {
  const { intent } = state
  if (intent.createPrepared) {
    return
  }
  if (!hostTakesExplicitOptions) {
    omitStructuredLaunchPermissionMode(state)
  }
  // Options without a model overlay the host's remembered model selection.
  const optionsMode: StructuredAgentSessionCreateParams['optionsMode'] =
    !intent.params.forkFrom &&
    hostTakesExplicitOptions &&
    state.selection.explicit?.model !== undefined
      ? 'replace-model-selection'
      : undefined
  if (intent.createMessageSupport !== true) {
    prepareLegacyStructuredLaunchPrompts(intent.sessionId)
    intent.createPrepared = true
    notifyStructuredLaunchListeners(intent.sessionId)
    return
  }
  const hadPrompt = hasStagedStructuredLaunchPrompt(intent.sessionId)
  const { firstMessage, deferred } = prepareStructuredLaunchPromptForCreate(
    intent.sessionId,
    intent.target,
    intent.sendSkillsSupport === true
  )
  if (!deferred && (hadPrompt || firstMessage)) {
    const beforeCreate = intent.beforeCreate
    intent.beforeCreate = () =>
      beforeCreate?.() !== false && issueStructuredLaunchPromptForCreate(intent.sessionId)
  }
  const launch = structuredLaunchCreateOptions(state, firstMessage !== undefined)
  const { options: requested, selection } = launch
  const options =
    requested && state.selection.explicit && !optionsMode
      ? structuredLaunchCompatibleOptions(intent.agent, requested)
      : requested
  const fast =
    launch.skipChatFast && intent.skipChatFastSupport ? { skipChatFast: true as const } : {}
  const params = {
    ...intent.params,
    ...(firstMessage
      ? { firstMessage: { ...firstMessage, ...fast, ...(selection ? { selection } : {}) } }
      : {}),
    ...(options ? { options } : {}),
    ...(optionsMode ? { optionsMode } : {})
  }
  intent.params = {
    ...params,
    envelope: {
      ...params.envelope,
      payloadFingerprint: structuredAgentSessionCreateFingerprint({
        sessionId: intent.sessionId,
        ...params
      })
    }
  }
  intent.createPrepared = true
  notifyStructuredLaunchListeners(intent.sessionId)
}

/** Hosts before options-mode may refuse an action's mode (older permission tables): the chat takes
 *  the host's new-chat default, as a phone launch does, and no later setOption re-applies it. */
function omitStructuredLaunchPermissionMode(state: StructuredLaunchState): void {
  const explicit = state.intent.explicitLaunchOptions
  if (explicit?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID] === undefined) {
    return
  }
  const { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: _omitted, ...rest } = explicit
  const kept = Object.keys(rest).length ? rest : undefined
  state.intent.explicitLaunchOptions = kept
  state.selection = { ...state.selection, explicit: kept }
}

function openingChoices(
  view: ReturnType<typeof structuredAgentSessionOptionView>,
  options: Readonly<Record<string, string>>,
  firstMessage: boolean,
  capture: boolean
) {
  const openingCodex = firstMessage && view.record.agent === 'codex'
  const rows = openingCodex ? structuredAgentSessionShownSnapshot(view) : undefined
  const selection = capture ? structuredAgentSessionMessageSelection(view, rows) : undefined
  const override = rows && !selection ? codexStandardOverride(view, rows) : undefined
  const launch = override === 'default' ? { ...options, serviceTier: 'default' } : options
  return {
    options: Object.keys(launch).length ? launch : undefined,
    selection,
    skipChatFast: override === 'unpicked'
  }
}

/** The first turn uses held picks over the action's choices over the chat's shown selection. */
function structuredLaunchCreateOptions(
  state: StructuredLaunchState,
  firstMessage: boolean
): {
  options?: Readonly<Record<string, string>>
  selection?: Readonly<Record<string, string>>
  skipChatFast?: boolean
} {
  const { intent } = state
  // A fork's options are its source's, which the host copies.
  if (intent.params.forkFrom) {
    return {}
  }
  const overlay = structuredLaunchOptionOverlay(state)
  const requested = structuredLaunchRequestedOptions({ ...state.selection, held: overlay })
  const firstFrame = firstFrameOptionState(intent.agent, intent.target, {
    newLaunch: !intent.params.resumeFrom,
    worktree: intent.params.worktree,
    seedsModel: intent.seedOptions?.model !== undefined
  })
  if (intent.params.resumeFrom) {
    holdStructuredLaunchCreatePicks(state)
    const picks = { ...requested, ...overlay }
    const options = firstMessage ? codexLaunchOptions(intent.agent, picks) : picks
    const view = structuredAgentSessionOptionView(
      firstFrame,
      undefined,
      options,
      state.selection.explicit
    )
    const hasLaunchBase = state.selection.explicit?.model !== undefined
    const capture = intent.sendSelectionSupport === true && hasLaunchBase
    return openingChoices(view, options, firstMessage, capture)
  }
  // Create has always carried options, so any host takes what the chat shows.
  const view = structuredAgentSessionOptionView(
    firstFrame,
    intent.seedOptions,
    { ...requested, ...overlay },
    state.selection.explicit
  )
  // A Codex seed can lag the host. Leave the opening turn on the created pair unless chosen.
  const explicit = state.selection.explicit
  const sendSelection =
    intent.agent !== 'codex' ||
    ['model', 'effort', 'fastMode', 'serviceTier'].some(
      (key) => Object.hasOwn(overlay, key) || (explicit && Object.hasOwn(explicit, key))
    )
  holdStructuredLaunchCreatePicks(state)
  // Keep the requested speed on the chat even when the first turn runs at Standard.
  const shown =
    requested?.model !== undefined
      ? requested
      : { ...structuredAgentSessionSendSelection(view), ...requested, ...overlay }
  // The level the view holds for an Antigravity model set with none starts with the first message;
  // a chat created empty keeps none until it sends one.
  const effort =
    firstMessage && intent.agent === 'antigravity'
      ? structuredAgentSessionOwnValue(view.record, 'effort')
      : undefined
  const speedModel = shown.fastMode && (shown.model ?? intent.seedOptions?.model)
  const options = codexLaunchOptions(
    intent.agent,
    effort ? { effort, ...shown } : shown,
    speedModel ? structuredAgentSessionDescribedModel(view, speedModel) : undefined
  )
  const hasLaunchBase =
    state.selection.seedPending !== true &&
    (intent.seedOptions !== undefined || state.selection.explicit?.model !== undefined)
  const capture = intent.sendSelectionSupport === true && hasLaunchBase && sendSelection
  return openingChoices(view, options, firstMessage, capture)
}

/** Later picks use the normal option path without holding publication behind startup. */
export function publishStructuredLaunchCreateOptions(
  state: StructuredLaunchState,
  receipt: StructuredAgentLaunchReceipt
): StructuredAgentLaunchReceipt | Promise<StructuredAgentLaunchReceipt> {
  if (state.intent.createMessageSupport !== true) {
    return applyStructuredLaunchExplicitOptions(state, receipt)
  }
  settleStructuredLaunchCreateOptions(state, {
    kind: 'accepted',
    options: state.intent.params.options ?? {}
  })
  void applyStructuredLaunchHeldOptions(state, receipt, false).catch((error: unknown) => {
    console.warn('[native-chat] applying a launch option failed', error)
  })
  return receipt
}

/** Every sender waits on the launch promise, so picks held during launch reach the host first. */
export function publishWithHeldOptions(
  state: StructuredLaunchState,
  created: Promise<StructuredAgentLaunchReceipt>
): Promise<StructuredAgentLaunchReceipt> {
  state.intent.prepareCreate = (hostTakesExplicitOptions) =>
    prepareStructuredLaunchCreateMessage(state, hostTakesExplicitOptions)
  const publishing: Promise<StructuredAgentLaunchReceipt> = created
    .then((receipt) =>
      state.promise === publishing
        ? publishStructuredLaunchCreateOptions(state, receipt)
        : state.intent.params.firstMessage
          ? receipt
          : state.promise
    )
    .catch((error: unknown) => {
      if (state.promise !== publishing && state.intent.params.firstMessage) {
        throw new StructuredAgentSessionCreateUnknownOutcomeError(
          'Opening message outcome belongs to the current attempt.',
          'agent_session_operation_unknown'
        )
      }
      throw error
    })
  return publishing
}
