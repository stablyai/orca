import { expect, it } from 'vitest'
import type { AiVaultAgent } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultSessionCliForkWorktreeId } from './ai-vault-session-cli-fork'

const offered = (agent: AiVaultAgent, currentAgent?: string) =>
  aiVaultSessionCliForkWorktreeId(
    {
      agent,
      sessionId: 'conversation-1',
      filePath: '/history/conversation-1.jsonl',
      structuredSession: {
        sessionId: 'chat-1',
        workspaceId: 'workspace-1',
        ...(currentAgent ? { agent: currentAgent } : {})
      }
    },
    { worktreeId: 'workspace-1', disabled: false }
  ) !== null

it('offers a new CLI for a conversation the chat has left only when its own file can be forked', () => {
  // OpenCode and OMP copy through the chat, which no longer runs the conversation.
  expect([offered('opencode'), offered('opencode', 'claude')]).toEqual([true, false])
  expect([offered('omp'), offered('omp', 'omp')]).toEqual([true, false])
  expect([offered('claude'), offered('claude', 'codex')]).toEqual([true, true])
})
