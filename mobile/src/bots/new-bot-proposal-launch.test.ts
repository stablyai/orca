import { describe, expect, it } from 'vitest'
import { botCreateOfferLaunchLine } from '../../../src/shared/bots/bot-create-offer-view'
import { proposalCreateParams, type BotProposal } from '../../../src/shared/bots/bot-proposal'
import type { Translate } from '../i18n/mobile-i18n'
import { mobileNativeChatSessionOptionSay } from '../session/native-chat/input/session-options/native-chat-session-option-copy'
import { mobileBotCreateOfferSay } from '../session/native-chat/transcript/bot-cards/mobile-bot-card-copy'
import {
  activeProposalLaunch,
  clearProposalLaunch,
  formatProposalLaunchValue,
  proposalAfterAgentPick,
  resolveNewBotPicking
} from './new-bot-proposal-launch'

const claudeProposal: BotProposal = {
  name: 'Critic',
  purpose: 'Reviews designs.',
  agent: 'claude',
  launch: { model: 'sonnet', options: { effort: 'high' } }
}

describe('mobile new bot proposal launch state', () => {
  it('clears proposal.launch immediately on agent switch so A -> B -> A does not resurrect stale launch', () => {
    const initial = { value: claudeProposal, origin: 'Proposed by Atlas' }

    // Re-picking the same agent keeps launch intact.
    const same = proposalAfterAgentPick(initial, 'claude', 'claude')
    expect(same?.value.launch).toEqual({ model: 'sonnet', options: { effort: 'high' } })

    // Switching A -> B clears launch immediately.
    const switched = proposalAfterAgentPick(same, 'claude', 'codex')
    expect(switched?.value.launch).toBeUndefined()
    expect(activeProposalLaunch(switched?.value, 'codex', 'claude')).toBeUndefined()

    // Switching B -> A keeps launch cleared and never forwards it to bots.create.
    const returned = proposalAfterAgentPick(switched, 'codex', 'claude')
    expect(returned?.value.launch).toBeUndefined()
    expect(activeProposalLaunch(returned?.value, 'claude', 'claude')).toBeUndefined()
    expect(
      proposalCreateParams(returned!.value, 'claude', {
        templatePackages: true,
        proposalAgent: 'claude'
      })
    ).not.toHaveProperty('launch')
  })

  it('supports clearing proposed launch while keeping the same agent and hides launch when swapped to another agent', () => {
    const initial = { value: claudeProposal, origin: 'Proposed by Atlas' }
    expect(activeProposalLaunch(initial.value, 'claude', 'claude')).toEqual({
      model: 'sonnet',
      options: { effort: 'high' }
    })
    // Host swapped unavailable requested agent to fallback: launch does not apply.
    expect(activeProposalLaunch(initial.value, 'codex', 'claude')).toBeUndefined()

    // Explicit same-agent reset to chat defaults clears launch without changing the agent.
    const cleared = clearProposalLaunch(initial)
    expect(cleared?.value.launch).toBeUndefined()
    expect(activeProposalLaunch(cleared?.value, 'claude', 'claude')).toBeUndefined()
    const params = proposalCreateParams(cleared!.value, 'claude', {
      templatePackages: true,
      proposalAgent: 'claude'
    })
    expect(params.agent).toBe('claude')
    expect(params).not.toHaveProperty('launch')
  })

  it('localizes effort copy through mobileNativeChatSessionOptionSay in non-English locales', () => {
    const localized = new Map<string, string>([
      ['chat.sessionOptionCopy.high', '高'],
      ['chat.botCards.offer.modelWithEffortLine', '模型：{{model}} · {{effort}}']
    ])
    const t: Translate = (key, defaultValue, values) => {
      const template = localized.get(key) ?? defaultValue
      return values
        ? Object.entries(values).reduce(
            (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
            template
          )
        : template
    }
    const sayOption = mobileNativeChatSessionOptionSay(t)
    const sayOffer = mobileBotCreateOfferSay(t)

    expect(formatProposalLaunchValue(claudeProposal.launch, 'claude', sayOption)).toBe(
      'Sonnet · 高'
    )
    expect(botCreateOfferLaunchLine(claudeProposal, 'claude', sayOffer, sayOption)).toBe(
      '模型：Sonnet · 高'
    )
  })

  it('falls back to null picking when launchValue disappears asynchronously while leaving other pickers alone', () => {
    expect(resolveNewBotPicking('launch', true)).toBe('launch')
    expect(resolveNewBotPicking('launch', false)).toBeNull()
    expect(resolveNewBotPicking('agent', false)).toBe('agent')
    expect(resolveNewBotPicking('computer', false)).toBe('computer')
    expect(resolveNewBotPicking('template', false)).toBe('template')
    expect(resolveNewBotPicking(null, false)).toBeNull()
  })
})
