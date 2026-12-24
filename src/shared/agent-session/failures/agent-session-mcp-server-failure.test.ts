import { describe, expect, it } from 'vitest'
import {
  agentSessionFailureWords,
  type AgentSessionFailureWordsContext
} from './agent-session-failure-words'
import { agentSessionFailureFact, readAgentSessionFailureFact } from './agent-session-failure'
import type { AgentSessionRefusalReference } from './agent-session-wire-refusals'

function mcpFailureText(
  context: Omit<AgentSessionFailureWordsContext, 'surface' | 'agentName'> = {},
  refusal?: AgentSessionRefusalReference
): string {
  return agentSessionFailureWords(
    agentSessionFailureFact('startFailed', {
      failedMcpServer: 'feishu-docs',
      ...(refusal ? { refusal } : {})
    }),
    { surface: 'row', agentName: 'DeepSeek Harness', ...context }
  ).text
}

describe('a failed start names the MCP server the agent blamed', () => {
  it('names the server and its fix before the start sentence and keeps the usual retry advice', () => {
    expect(mcpFailureText()).toBe(
      "The feishu-docs MCP server failed to connect. Reconnect it or remove it. DeepSeek Harness couldn't start. Send your message to try again."
    )
  })

  it('keeps the command or Retry control advice', () => {
    expect(mcpFailureText({ command: 'compact' })).toMatch(/Run \/compact again\.$/)
    expect(mcpFailureText({ retryControl: true })).toMatch(/DeepSeek Harness couldn't start\.$/)
  })

  it('keeps the new-chat advice when the refusal cannot be resumed', () => {
    expect(mcpFailureText({}, { code: 'structured_agent_session_unsupported' })).toBe(
      "DeepSeek Harness couldn't start. Start a new chat to continue."
    )
  })

  it('reads only a server name a sentence can show', () => {
    const read = (failedMcpServer: unknown) =>
      readAgentSessionFailureFact({ kind: 'startFailed', failedMcpServer })?.failedMcpServer
    expect(read(' feishu-docs ')).toBe('feishu-docs')
    expect(read('')).toBeUndefined()
    expect(read('a(b)')).toBeUndefined()
    expect(read('a\nb')).toBeUndefined()
    expect(read('x'.repeat(129))).toBeUndefined()
  })
})
