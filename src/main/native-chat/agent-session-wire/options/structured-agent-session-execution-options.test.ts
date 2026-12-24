import { describe, expect, it } from 'vitest'
import { structuredAgentSessionSeedCatalog } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { createStructuredAgentSessionOptionState } from '../../../../shared/agent-session/options/structured-agent-session-options'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView
} from '../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { foundAgentSessionRecord } from '../../../runtime/agent-session/records/agent-session-record-founding'
import { pickAgentSessionOption } from '../../../runtime/agent-session/records/agent-session-record-options'
import { claudeAndCodexDeclared } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: captureStructuredExecutionOptions only reads definition().restingOptions.
    adapter: {
      compact: () => {
        throw new Error('unused')
      }
    } as unknown as StructuredAgentSessionAdapter
  }
])
const antigravityCatalog = structuredAgentSessionSeedCatalog('antigravity')

describe('structured agent session execution options', () => {
  it('keeps recalled Fast on its Codex model before and after a model pick settles', () => {
    const record = foundAgentSessionRecord(
      {
        ...agentSessionRecordFixture(),
        provider: 'codex',
        options: { model: 'a', rememberedServiceTier: 'priority' }
      },
      { now: 1, claimKeyId: 'test' }
    )
    const ctx = {
      agent: 'codex',
      agents: claudeAndCodexDeclared(),
      persistedOptions: record.options,
      serviceTierFromMemory: record.serviceTierFromMemory
    }
    expect(captureStructuredExecutionOptions(ctx, undefined, { model: 'a' })).toEqual({
      options: { model: 'a', serviceTier: 'priority' }
    })
    expect(captureStructuredExecutionOptions(ctx, undefined, { model: 'b' })).toEqual({
      options: { model: 'b', serviceTier: 'default' }
    })
    const at = {
      sessionId: record.sessionId,
      fence: record.lease.runtimeFence,
      models: undefined,
      now: 2
    }
    const switchModel = (from: typeof record) =>
      pickAgentSessionOption(from, { ...at, key: 'model', value: 'b' }).options
    expect(switchModel(record)).toEqual({ model: 'b', serviceTier: 'default' })
    const explicit = pickAgentSessionOption(record, {
      ...at,
      key: 'serviceTier',
      value: 'priority'
    })
    expect(switchModel(explicit)).toEqual({ model: 'b', serviceTier: 'priority' })
  })

  it('keeps standalone effort in openingMessageOptions when model is unset', () => {
    expect(openingMessageOptions({ effort: 'xhigh' })).toEqual({ options: { effort: 'xhigh' } })
    expect(openingMessageOptions({ effort: 'xhigh', interactionMode: 'plan' })).toEqual({
      options: { effort: 'xhigh', interactionMode: 'plan' }
    })
    expect(openingMessageOptions({ model: 'gemini-4-neon', effort: 'xhigh' })).toEqual({
      options: { model: 'gemini-4-neon', effort: 'xhigh' }
    })
    expect(openingMessageOptions({})).toEqual({})
  })

  it('preserves saved standalone effort before options answer while keeping explicit overrides', () => {
    const ctx = {
      agent: 'antigravity',
      agents: antigravityAgents,
      persistedOptions: { effort: 'xhigh' }
    }
    const initial = createStructuredAgentSessionOptionState('antigravity', antigravityCatalog)

    const preAnswer = structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(initial, undefined, {}),
      false
    )
    expect(captureStructuredExecutionOptions(ctx, preAnswer.options, preAnswer.selection)).toEqual({
      options: { effort: 'xhigh' }
    })

    // Non-model explicit overlay without seed forwards as options so host-saved fields survive.
    const explicitEffort = structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(initial, undefined, {}, { effort: 'high' }),
      false
    )
    expect(explicitEffort).toEqual({ options: { effort: 'high' } })
    expect(
      captureStructuredExecutionOptions(ctx, explicitEffort.options, explicitEffort.selection)
    ).toEqual({
      options: { effort: 'high' }
    })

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
