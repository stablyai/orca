import { describe, expect, it } from 'vitest'
import { PolicyView } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { BOT_DETAIL } from './cloud-bots-api-fixtures'
import { policyInputFrom } from './cloud-bot-policy-edit'
import { publishDraftOf, publishPolicyInput } from './cloud-bot-publish-policy'
import {
  cloudBotLoginAgent,
  cloudBotLoginProvider,
  cloudBotPolicyLoginAgent
} from './cloud-bot-login-provider'

const codexPolicy = PolicyView.parse({
  ...BOT_DETAIL.policy,
  harness: { agent: 'codex', model: 'gpt-5-codex', effort: 'high' },
  payer: { kind: 'agent_login', agent: 'codex' }
})

describe('whose login a cloud bot runs on', () => {
  it('names Codex for a Codex bot and Claude otherwise', () => {
    expect(cloudBotLoginProvider('codex')).toBe('Codex')
    expect(cloudBotLoginProvider('claude')).toBe('Claude')
    expect(cloudBotLoginProvider(undefined)).toBe('Claude')
    expect(cloudBotLoginAgent('something_new')).toBe('claude')
  })

  it('reads the payer first, then the harness', () => {
    expect(cloudBotPolicyLoginAgent(codexPolicy)).toBe('codex')
    expect(cloudBotPolicyLoginAgent(BOT_DETAIL.policy)).toBe('claude')
  })

  it('a settings save keeps a Codex bot on Codex, with its effort', () => {
    const input = policyInputFrom(
      codexPolicy,
      publishPolicyInput(publishDraftOf(codexPolicy.publish), codexPolicy.repo.baseBranch)
    )
    expect(input.harness).toEqual({ agent: 'codex', model: 'gpt-5-codex', effort: 'high' })
    expect(input.payer).toEqual({ kind: 'agent_login', agent: 'codex' })
  })
})
