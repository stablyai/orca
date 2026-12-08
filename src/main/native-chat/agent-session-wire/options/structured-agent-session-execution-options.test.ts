import { describe, expect, it } from 'vitest'
import { structuredAgentSessionSeedCatalog } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { createStructuredAgentSessionOptionState } from '../../../../shared/agent-session/options/structured-agent-session-options'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView
} from '../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import {
  captureStructuredExecutionOptions,
  openingMessageOptions
} from './structured-agent-session-execution-options'

const antigravity = acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC)
const antigravityAgents = new StructuredAgentRegistry([
  {
    definition: antigravity,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: captureStructuredExecutionOptions only reads definition().restingOptions from the registry.
    adapter: {
      compact: () => {
        throw new Error('unused')
      }
    } as unknown as StructuredAgentSessionAdapter
  }
])
const antigravityCatalog = structuredAgentSessionSeedCatalog('antigravity')

describe('structured agent session execution options', () => {
  it('keeps standalone effort in openingMessageOptions when model is unset', () => {
    expect(openingMessageOptions({ effort: 'xhigh' })).toEqual({
      options: { effort: 'xhigh' }
    })
    expect(openingMessageOptions({ effort: 'xhigh', interactionMode: 'plan' })).toEqual({
      options: { effort: 'xhigh', interactionMode: 'plan' }
    })
    expect(openingMessageOptions({ model: 'gemini-4-neon', effort: 'xhigh' })).toEqual({
      options: { model: 'gemini-4-neon', effort: 'xhigh' }
    })
    expect(openingMessageOptions({})).toEqual({})
  })

  it('preserves saved standalone effort on send before options answer and keeps explicit model+effort', () => {
    const ctx = {
      agent: 'antigravity',
      agents: antigravityAgents,
      persistedOptions: { effort: 'xhigh' }
    }
    const initial = createStructuredAgentSessionOptionState('antigravity', antigravityCatalog)

    // Pre-answer send without launch seed omits selection so host persisted effort survives.
    const preAnswer = structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(initial, undefined, {}),
      false
    )
    expect(captureStructuredExecutionOptions(ctx, preAnswer.options, preAnswer.selection)).toEqual({
      options: { effort: 'xhigh' }
    })

    // Explicit effort-only launch option survives into selection and host capture.
    const explicitEffort = structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(initial, undefined, {}, { effort: 'xhigh' }),
      true
    )
    expect(
      captureStructuredExecutionOptions(ctx, explicitEffort.options, explicitEffort.selection)
    ).toEqual({
      options: { effort: 'xhigh' }
    })

    // Explicit model + effort selection stays intact.
    const modelAndEffort = structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(
        initial,
        undefined,
        {},
        { model: 'gemini-4-neon', effort: 'xhigh' }
      ),
      true
    )
    expect(
      captureStructuredExecutionOptions(ctx, modelAndEffort.options, modelAndEffort.selection)
    ).toEqual({
      options: { model: 'gemini-4-neon', effort: 'xhigh' }
    })
  })
})
