import type {
  SelectionOperation,
  SelectionOutcome
} from '../../../../../shared/agent-session/options/selection/structured-agent-session-selection-operations'
import { firstFrameOptionState } from '../options/structured-agent-session-option-first-frame'
import { structuredAgentSessionDescribedModel } from '../../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import {
  codexChatSpeed,
  codexLaunchOptions
} from '../../../../../shared/native-chat/input/session-options/codex-chat-speed'
import type { AgentSessionWriteFailure } from '../../../../../shared/agent-session/failures/agent-session-write-failure'
import {
  STRUCTURED_LAUNCH_OPTION_IDS,
  structuredLaunchCompatibleOptions,
  structuredLaunchRequestedOptions
} from '../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { structuredSessionSelectionController } from '../options/structured-agent-session-selection-controller'
import type { StructuredLaunchState } from './structured-agent-session-launch-state-store'
import { StructuredAgentSessionLaunchCancelledError } from './structured-agent-session-launch-recovery'

export type LegacyPrerequisites = {
  intent: StructuredLaunchState['intent']
  decision: Promise<AgentSessionWriteFailure | undefined>
  advance?: () => void
}

export function createLegacyPrerequisites(
  state: StructuredLaunchState,
  controller: ReturnType<typeof structuredSessionSelectionController>,
  send: (key: string, value: string) => Promise<SelectionOutcome>,
  handoff: () => void
): LegacyPrerequisites {
  const result = Promise.withResolvers<AgentSessionWriteFailure | undefined>()
  const active: LegacyPrerequisites = { intent: state.intent, decision: result.promise }
  const context = new Map<string, SelectionOperation>()
  const direct = new Set<string>()
  const enrolled = new Set<SelectionOperation>()
  let pending = 0
  let release = () => {}
  const finish = (failure?: AgentSessionWriteFailure, error?: unknown) => {
    if (!active.advance) {
      return
    }
    active.advance = undefined
    release()
    context.clear()
    enrolled.clear()
    if (error !== undefined) {
      result.reject(error)
    } else {
      // Remaining picker work has its own result and must not delay failed action handback.
      if (failure) {
        handoff()
      }
      result.resolve(failure)
    }
  }
  const perform = (key: string, value: string) => {
    if (state.cancelled) {
      throw new StructuredAgentSessionLaunchCancelledError()
    }
    if (key === 'fastMode' && state.intent.agent === 'codex') {
      // The legacy setOption validator accepts only the tier id.
      const { intent, selection } = state
      const model =
        context.get('model')?.value ?? selection.explicit?.model ?? selection.seed?.model
      const catalog =
        model && value === 'true'
          ? firstFrameOptionState('codex', intent.target, {
              newLaunch: !intent.params.resumeFrom,
              worktree: intent.params.worktree,
              seedsModel: intent.seedOptions?.model !== undefined
            })
          : undefined
      const row =
        catalog && model ? structuredAgentSessionDescribedModel(catalog, model) : undefined
      return send('serviceTier', codexLaunchOptions('codex', { fastMode: value }, row).serviceTier)
    }
    return send(key, value)
  }
  const enroll = (
    key: string,
    value: string,
    required: boolean,
    operation?: SelectionOperation
  ) => {
    pending++
    if (operation) {
      enrolled.add(operation)
    }
    const request = operation
      ? controller.transmit(operation, () => perform(key, value))
      : (async () => perform(key, value))()
    void request.then(
      (outcome) => {
        pending--
        if (!active.advance) {
          return
        }
        if (!controller.isCurrent()) {
          finish(undefined, new Error('Conversation selection owner retired.'))
        } else if (
          required &&
          (outcome.kind === 'refused' || outcome.kind === 'unknown') &&
          outcome.failure
        ) {
          finish(outcome.failure)
        } else {
          active.advance()
        }
      },
      (error: unknown) => finish(undefined, error)
    )
  }
  active.advance = () => {
    if (!controller.isCurrent() || state.cancelled) {
      finish(
        undefined,
        state.cancelled
          ? new StructuredAgentSessionLaunchCancelledError()
          : new Error('Conversation selection owner retired.')
      )
      return
    }
    for (const key of STRUCTURED_LAUNCH_OPTION_IDS) {
      const operation = controller.current(key)
      if (operation) {
        context.set(key, operation)
      }
    }
    const held = Object.fromEntries([...context].map(([key, operation]) => [key, operation.value]))
    const { agent } = state.intent
    const { explicit, seed } = state.selection
    // Legacy model picks already keep the host's seed. Only a named launch must clear it.
    let requested = structuredLaunchRequestedOptions({ agent, explicit, held })
    if (
      agent === 'codex' &&
      explicit?.model &&
      codexChatSpeed(seed) &&
      requested &&
      !codexChatSpeed(requested)
    ) {
      requested = { ...requested, serviceTier: 'default' }
    }
    const compatible = requested && structuredLaunchCompatibleOptions(agent, requested)
    for (const key of STRUCTURED_LAUNCH_OPTION_IDS) {
      const operation = context.get(key)
      if (operation && !operation.outcome && !enrolled.has(operation)) {
        enroll(key, operation.value, requested?.[key] !== undefined, operation)
      }
      const value = compatible?.[key]
      if (
        value !== undefined &&
        !context.has(key) &&
        !direct.has(key) &&
        (key !== 'fastMode' || (agent === 'codex' && !compatible?.serviceTier))
      ) {
        if (!pending) {
          direct.add(key)
          enroll(key, value, requested?.[key] !== undefined)
        }
        return
      }
    }
    if (pending) {
      return
    }
    finish()
  }
  release = controller.subscribe(() => {
    if (!controller.isCurrent()) {
      active.advance?.()
    }
  })
  return active
}
