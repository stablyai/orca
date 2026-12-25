import { describe, expect, it } from 'vitest'
import { conversationNameSeed } from '../../source-control/ai/generation/conversation-name-generation'
import { buildAgentSessionContinuationPrompt } from './agent-session-continuation'
import { readAgentSessionContinuationSourceTitle } from './agent-session-continuation-source-title'

describe('readAgentSessionContinuationSourceTitle', () => {
  it('titles a next-message hand-off session from the user words after the block', () => {
    const catchUp = buildAgentSessionContinuationPrompt(
      {
        sourceAgent: null,
        sourceKind: 'chat',
        capturedText: 'assistant: earlier work',
        sourceWorkingDirectory: '/repo'
      },
      'focused',
      true
    )!
    expect(conversationNameSeed(catchUp)).toBe('The saved chat history below provides context…')
    expect(readAgentSessionContinuationSourceTitle(`${catchUp}\n\nFix the login redirect`)).toBe(
      'Fix the login redirect'
    )
    expect(readAgentSessionContinuationSourceTitle(catchUp)).toBeNull()
  })

  it('returns a real source title from either opening', () => {
    for (const withNextMessage of [false, true]) {
      const prompt = buildAgentSessionContinuationPrompt(
        {
          sourceAgent: 'claude',
          sourceKind: 'chat',
          capturedText: 'user: fix the login redirect',
          sourceTitle: 'Fix login redirect'
        },
        'focused',
        withNextMessage
      )!
      expect(readAgentSessionContinuationSourceTitle(prompt)).toBe('Fix login redirect')
    }
  })
})
