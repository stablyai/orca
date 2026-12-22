import {
  StructuredAgentSessionCreateRefusalError,
  StructuredAgentSessionCreateUnknownOutcomeError
} from './structured-agent-session-launch-errors'
import { abandonStructuredAgentSessionLaunchIntent } from './structured-agent-session-launch-abandon'
import {
  AGENT_PROFILE_OPTION_ID,
  supportsAgentProfileChat
} from '../../../../../shared/agent-launch/profiles/agent-profiles'
import { CODEX_PROFILE_HOME_BINDING_OPTION_ID } from '../../../../../shared/agent-launch/startup/codex-profile'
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
  structuredAgentSessionOptionView,
  structuredAgentSessionSendSelection
} from '../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { firstFrameOptionState } from '@/components/native-chat/session/options/structured/structured-agent-session-option-first-frame'
import {
  applyStructuredLaunchHeldOptions,
  applyStructuredLaunchExplicitOptions,
  holdStructuredLaunchCreatePicks,
  structuredLaunchOptionOverlay,
  settleStructuredLaunchCreateOptions
} from './structured-agent-session-launch-options'
import { structuredAgentSessionDrawnValues } from '../../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import { encodeStructuredAgentSessionOptionValue } from '../../../../../shared/agent-session/options/selection/structured-agent-session-option-codec'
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
  const profile =
    !intent.params.forkFrom && supportsAgentProfileChat(intent.agent)
      ? intent.explicitLaunchOptions?.[AGENT_PROFILE_OPTION_ID]
      : undefined
  if (
    profile !== undefined &&
    (intent.createMessageSupport !== true || !hostTakesExplicitOptions)
  ) {
    const message =
      'Profile chats are unsupported on this execution host. Update Orca on the host to open a chat with a profile.'
    abandonStructuredAgentSessionLaunchIntent(intent)
    throw new StructuredAgentSessionCreateRefusalError(
      message,
      'structured_agent_session_unsupported',
      undefined,
      undefined,
      message
    )
  }
  if (!hostTakesExplicitOptions) {
    omitStructuredLaunchPermissionMode(state)
  }
  // Options without a model overlay the host's remembered model selection; a profile names its own.
  const optionsMode: StructuredAgentSessionCreateParams['optionsMode'] =
    !intent.params.forkFrom &&
    hostTakesExplicitOptions &&
    (state.selection.explicit?.model !== undefined || profile !== undefined)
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
  const { options: requested, selection } = structuredLaunchCreateOptions(
    state,
    firstMessage !== undefined
  )
  const compatible =
    requested && state.selection.explicit && !optionsMode
      ? structuredLaunchCompatibleOptions(intent.agent, requested)
      : requested
  const binding = intent.explicitLaunchOptions?.[CODEX_PROFILE_HOME_BINDING_OPTION_ID]
  const options =
    profile !== undefined
      ? {
          ...compatible,
          [AGENT_PROFILE_OPTION_ID]: profile,
          ...(binding !== undefined ? { [CODEX_PROFILE_HOME_BINDING_OPTION_ID]: binding } : {})
        }
      : compatible
  const params = {
    ...intent.params,
    ...(firstMessage
      ? { firstMessage: { ...firstMessage, ...(selection !== undefined ? { selection } : {}) } }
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

/** The first turn uses held picks over the action's choices over the chat's shown selection. */
function structuredLaunchCreateOptions(
  state: StructuredLaunchState,
  firstMessage: boolean
): {
  options?: Readonly<Record<string, string>>
  selection?: Readonly<Record<string, string>>
} {
  const { intent } = state
  // A fork's options are its source's, which the host copies.
  if (intent.params.forkFrom) {
    return {}
  }
  const overlay = structuredLaunchOptionOverlay(state)
  const requested = structuredLaunchRequestedOptions({ ...state.selection, held: overlay })
  // A profile launch's seed holds no Settings model or effort (profileLaunchSeed).
  const seedOptions = intent.seedOptions
  const firstFrame = firstFrameOptionState(intent.agent, intent.target, {
    newLaunch: !intent.params.resumeFrom,
    worktree: intent.params.worktree,
    seedsModel: seedOptions?.model !== undefined
  })
  if (intent.params.resumeFrom) {
    holdStructuredLaunchCreatePicks(state)
    const options = { ...requested, ...overlay }
    const view = structuredAgentSessionOptionView(
      firstFrame,
      undefined,
      options,
      state.selection.explicit
    )
    const hasLaunchBase = state.selection.explicit?.model !== undefined
    return {
      ...(Object.keys(options).length ? { options } : {}),
      ...(intent.sendSelectionSupport && hasLaunchBase
        ? { selection: structuredAgentSessionMessageSelection(view) }
        : {})
    }
  }
  // Create has always carried options, so any host takes what the chat shows.
  const view = structuredAgentSessionOptionView(
    firstFrame,
    seedOptions,
    { ...requested, ...overlay },
    state.selection.explicit
  )
  const drawn = structuredAgentSessionDrawnValues(view)
  // Model and effort remain raw action input; tier retains its existing display projection.
  const held = Object.fromEntries(
    Object.entries(overlay).map(([id, encoded]) => {
      const value = id === 'model' || id === 'effort' ? undefined : drawn[id]?.value
      const shown = value === undefined ? null : encodeStructuredAgentSessionOptionValue(id, value)
      return [id, shown ?? encoded]
    })
  )
  // A Codex seed can lag the host. Leave the opening turn on the created pair unless chosen.
  const explicit = state.selection.explicit
  const sendSelection =
    intent.agent !== 'codex' ||
    ['model', 'effort', 'fastMode', 'serviceTier'].some(
      (key) => Object.hasOwn(overlay, key) || (explicit && Object.hasOwn(explicit, key))
    )
  holdStructuredLaunchCreatePicks(state)
  const shown =
    requested?.model !== undefined
      ? requested.model === overlay.model
        ? { ...requested, ...held }
        : requested
      : {
          ...structuredAgentSessionSendSelection(view),
          ...requested,
          ...held
        }
  // The level the view holds for an Antigravity model set with none starts with the first message;
  // a chat created empty keeps none until it sends one.
  const effort =
    firstMessage && intent.agent === 'antigravity'
      ? structuredAgentSessionOwnValue(view.record, 'effort')
      : undefined
  const options = effort ? { effort, ...shown } : shown
  const hasLaunchBase =
    state.selection.seedPending !== true &&
    (intent.seedOptions !== undefined || state.selection.explicit?.model !== undefined)
  return {
    ...(Object.keys(options).length ? { options } : {}),
    ...(intent.sendSelectionSupport && hasLaunchBase && sendSelection
      ? { selection: structuredAgentSessionMessageSelection(view) }
      : {})
  }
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
