import { describe, expect, it } from 'vitest'
import {
  planCommitMessageGeneration,
  type CommitMessagePlan,
  type CommitMessagePlanInput
} from '../../../shared/source-control/ai/generation/commit-message-plan'
import { codexUnavailableModelRetryPlan } from './codex-unavailable-model-retry'

const BASE_ARGS = ['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only']
// Verbatim `codex exec` 0.165.0 refusal on a ChatGPT login.
const refused = (model: string) => ({
  label: 'Codex',
  exitCode: 1,
  stdout: '',
  stderr: `Reading prompt from stdin...\nOpenAI Codex v0.165.0\nERROR: The '${model}' model is not supported when using Codex with a ChatGPT account.`
})

function planCodex(input: Omit<CommitMessagePlanInput, 'agentId'>): CommitMessagePlan {
  const result = planCommitMessageGeneration({ agentId: 'codex', ...input }, 'Name it.')
  if (!result.ok) {
    throw new Error(`Expected codex plan to succeed: ${result.error}`)
  }
  return result.plan
}

describe('codexUnavailableModelRetryPlan', () => {
  it('drops only Orca-generated effort and preserves explicit user effort overrides on retry', () => {
    // User explicitly overrides both model and effort (matching thinkingLevel): retry drops only the model.
    const explicitBoth = planCodex({
      model: 'gpt-5.6-terra',
      thinkingLevel: 'low',
      agentArgs: '-c model="gpt-5.4-mini" -c model_reasoning_effort=low'
    })
    const explicitBothRetry = codexUnavailableModelRetryPlan(explicitBoth, refused('gpt-5.4-mini'))
    expect(explicitBothRetry?.refusedModel).toBe('gpt-5.4-mini')
    expect(explicitBothRetry?.plan.args).toEqual([...BASE_ARGS, '-c', 'model_reasoning_effort=low'])

    // User overrides only model via -c: Orca's generated effort precedes -c model= and is still dropped.
    const explicitModelOnly = planCodex({
      model: 'gpt-5.6-terra',
      thinkingLevel: 'low',
      agentArgs: '-c model=gpt-5.6-terra'
    })
    const explicitModelOnlyRetry = codexUnavailableModelRetryPlan(
      explicitModelOnly,
      refused('gpt-5.6-terra')
    )
    expect(explicitModelOnlyRetry?.refusedModel).toBe('gpt-5.6-terra')
    expect(explicitModelOnlyRetry?.plan.args).toEqual(BASE_ARGS)

    // User overrides --model and effort matching thinkingLevel: user effort immediately follows --model and stays.
    const explicitModelFlagAndEffort = planCodex({
      model: 'gpt-5.6-terra',
      thinkingLevel: 'low',
      agentArgs: '--model gpt-5.4-mini -c model_reasoning_effort=low'
    })
    const explicitFlagRetry = codexUnavailableModelRetryPlan(
      explicitModelFlagAndEffort,
      refused('gpt-5.4-mini')
    )
    expect(explicitFlagRetry?.refusedModel).toBe('gpt-5.4-mini')
    expect(explicitFlagRetry?.plan.args).toEqual([...BASE_ARGS, '-c', 'model_reasoning_effort=low'])

    // Orca-generated model and effort (including with prefix override args) are both dropped.
    const orcaModel = planCodex({ model: 'gpt-5.5', thinkingLevel: 'low' })
    const orcaRetry = codexUnavailableModelRetryPlan(orcaModel, refused('gpt-5.5'))
    expect(orcaRetry?.refusedModel).toBe('gpt-5.5')
    expect(orcaRetry?.plan.args).toEqual(BASE_ARGS)

    const withPrefix = planCodex({
      model: 'gpt-5.5',
      thinkingLevel: 'low',
      agentCommandOverride: 'codex --profile work'
    })
    expect(codexUnavailableModelRetryPlan(withPrefix, refused('gpt-5.5'))?.plan.args).toEqual([
      '--profile',
      'work',
      ...BASE_ARGS
    ])

    // A refusal of another model, or Config default (no model sent), is not retried.
    expect(codexUnavailableModelRetryPlan(orcaModel, refused('gpt-5.4-mini'))).toBeNull()
    expect(
      codexUnavailableModelRetryPlan(
        planCodex({ model: 'default', thinkingLevel: 'low' }),
        refused('gpt-5.5')
      )
    ).toBeNull()
  })
})
