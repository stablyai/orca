// A copy's id is `<built-in agent>.<slug>`; a custom agent's id has no dot. So neither can be
// taken for the other, wherever an id is read.
import { describe, expect, it } from 'vitest'
import {
  customAcpAgentIdFromName,
  isValidCustomAcpAgentId,
  normalizeCustomAcpAgents
} from '../../acp/custom-acp-agents'
import { resolveCustomHookRoute } from '../../agent-hook-listener/source-routing'
import { isStructuredAgentId } from '../../agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isAiVaultAgent } from '../../ai-vault/contracts/ai-vault-types'
import { BotAgentSchema } from '../../bots/core/bot-agents'
import { normalizeCustomCliAgents } from '../custom-cli-agents'
import { agentCopyBase, agentCopyForAgent, isAgentCopyId } from './agent-copy-id'
import { normalizeAgentCopies, resolveAgentSelection } from './agent-copies'

const acp = (id: string) => ({ id, name: 'Custom', command: 'custom-acp', args: [] })
const cli = (id: string) => ({ id, name: 'Custom', command: 'custom-cli', args: [] })

describe('ids of agent copies and custom agents', () => {
  it.each(['claude.work', 'codex.my-setup', 'mistral-vibe.a'])(
    'reads %s as a copy, never as a custom agent',
    (id) => {
      expect(isAgentCopyId(id)).toBe(true)
      expect(isValidCustomAcpAgentId(id)).toBe(false)
      expect(normalizeCustomAcpAgents([acp(id)])).toEqual([])
      expect(normalizeCustomCliAgents([cli(id)])).toEqual([])
      expect(isStructuredAgentId(id)).toBe(false)
      expect(isAiVaultAgent(id)).toBe(false)
      expect(BotAgentSchema.safeParse(id).success).toBe(false)
      expect(resolveCustomHookRoute(`/hook/custom/claude/${id}`)).toBeNull()
    }
  )

  // The built-in's name may lead a custom id, but only a dot would make it a copy.
  it.each(['claude-work', 'claude_work', 'claude-acp', 'my-agent', 'claudework'])(
    'reads %s as a custom agent, never as a copy',
    (id) => {
      expect(normalizeCustomAcpAgents([acp(id)]).map((agent) => agent.id)).toEqual([id])
      expect(normalizeCustomCliAgents([cli(id)]).map((agent) => agent.id)).toEqual([id])
      expect(isStructuredAgentId(id)).toBe(true)
      expect(resolveCustomHookRoute(`/hook/custom/claude/${id}`)?.agentId).toBe(id)
      expect(isAgentCopyId(id)).toBe(false)
      expect(agentCopyBase(id)).toBeNull()
      expect(agentCopyForAgent('claude.work', id)).toBeUndefined()
      const agentCopies = [{ id, name: 'Custom', agent: 'claude' as const }]
      expect(normalizeAgentCopies(agentCopies)).toEqual([])
      expect(resolveAgentSelection(id, { agentCopies })).toBeNull()
    }
  )

  it('makes no copy of a custom agent, and no custom agent with an id like a copy', () => {
    expect(isAgentCopyId('my-agent.work')).toBe(false)
    expect(isAgentCopyId('claude-acp.work')).toBe(false)
    expect(customAcpAgentIdFromName('claude.work')).toBe('claude-work')
  })
})
