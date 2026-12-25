import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from './agent-chat-permission-mode'
import {
  NATIVE_CHAT_AGENTS,
  agentChatPermissionModes,
  savedChatPermissionMode,
  type NativeChatAgent
} from './agent-chat-permission-support'

const ALL_CHOICES = [
  'ask',
  'accept-edits',
  'auto',
  'full-access',
  'own'
] as const satisfies readonly AgentChatPermissionChoice[]

const FALLBACKS: Partial<
  Record<NativeChatAgent, Partial<Record<AgentChatPermissionChoice, AgentChatPermissionChoice>>>
> = {
  codex: { 'accept-edits': 'ask' },
  copilot: { 'accept-edits': 'ask' },
  kimi: { 'accept-edits': 'ask' },
  goose: { 'accept-edits': 'ask' },
  droid: { 'accept-edits': 'ask' },
  hermes: { auto: 'ask' },
  grok: { 'accept-edits': 'ask', auto: 'ask' },
  opencode: { 'accept-edits': 'ask', auto: 'ask' },
  opencode2: { 'accept-edits': 'ask', auto: 'ask' },
  omp: { 'accept-edits': 'ask', auto: 'ask' },
  cursor: { 'accept-edits': 'ask', auto: 'ask' },
  kiro: { 'accept-edits': 'ask', auto: 'ask' },
  kilo: { 'accept-edits': 'ask', auto: 'ask' },
  'mimo-code': { 'accept-edits': 'ask', auto: 'ask' },
  gemini: { 'accept-edits': 'ask', auto: 'ask' },
  cline: { 'accept-edits': 'ask', auto: 'ask' },
  muse: { 'accept-edits': 'ask', auto: 'ask' },
  dsh: { 'accept-edits': 'ask', auto: 'ask' },
  'qoder-cn': { 'accept-edits': 'ask', auto: 'ask' },
  // zcode reserves Auto: its runtime denies it, so a saved auto reads as ask.
  zcode: { auto: 'ask' }
}

describe('savedChatPermissionMode', () => {
  it('keeps every supported mode including full-access across all native chat agents and falls back only unsupported modes to ask', () => {
    const agentsWithModes: NativeChatAgent[] = []
    const agentsWithoutModes: NativeChatAgent[] = []

    for (const agent of NATIVE_CHAT_AGENTS) {
      const support = agentChatPermissionModes(agent)
      if (!support) {
        agentsWithoutModes.push(agent)
        continue
      }
      agentsWithModes.push(agent)
      for (const choice of ALL_CHOICES) {
        const expected = FALLBACKS[agent]?.[choice] ?? choice
        expect(savedChatPermissionMode(support, choice), `${agent} <- ${choice}`).toBe(expected)
      }
    }

    expect(agentsWithModes).toHaveLength(25)
    expect(agentsWithoutModes).toEqual(['pi', 'aug'])
  })
})
