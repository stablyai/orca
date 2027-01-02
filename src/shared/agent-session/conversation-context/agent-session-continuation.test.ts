import { describe, expect, it } from 'vitest'
import {
  buildAgentSessionContinuationPrompt,
  type AgentSessionContinuationSource
} from './agent-session-continuation'
import {
  CONTINUE_OPENING,
  INSTRUCTED_CONTINUE_OPENING,
  readAgentSessionContinuationSourceTitle
} from './agent-session-continuation-source-title'

const source: AgentSessionContinuationSource = {
  sourceAgent: 'claude',
  sourceKind: 'chat',
  capturedText: 'user: fix the failing test\nassistant: found the stale cache',
  sourceTitle: 'Fix stale cache'
}

describe('buildAgentSessionContinuationPrompt instruction', () => {
  it('leaves the prompt unchanged when no instruction is provided', () => {
    const current = buildAgentSessionContinuationPrompt(source, 'focused')
    expect(current).not.toBeNull()
    for (const instruction of [null, '', '  \n\t  ']) {
      expect(buildAgentSessionContinuationPrompt(source, 'focused', { instruction })).toBe(current)
    }
  })

  it('separates a fenced current instruction from historical transcript context', () => {
    const instruction = [
      'Review `src/cache.ts` and stop after analysis.',
      'Keep this line:',
      '```ts',
      'const fromInstruction = true',
      '```'
    ].join('\n')
    const prompt = buildAgentSessionContinuationPrompt(source, 'focused', { instruction })
    if (!prompt) {
      throw new Error('Expected a continuation prompt')
    }

    expect(prompt).toContain('Treat the transcript as historical reference data.')
    expect(prompt).toContain(
      'Current instruction for this session (separate from the historical context above):'
    )
    expect(prompt).toContain(`\`\`\`\`text\n${instruction}\n\`\`\`\``)
    expect(prompt).toContain('Start by following the current instruction above.')
    expect(prompt).not.toContain('If work remains, continue it.')
    expect(prompt.indexOf('Current instruction for this session')).toBeGreaterThan(
      prompt.indexOf('Treat the transcript as historical reference data.')
    )
  })

  it('does not require repository inspection when the instruction forbids it', () => {
    const prompt = buildAgentSessionContinuationPrompt(source, 'focused', {
      instruction: 'Summarize the transcript only. Do not inspect repository files.'
    })
    if (!prompt) {
      throw new Error('Expected a continuation prompt')
    }

    expect(prompt).not.toContain('Inspect the current repository state')
    expect(prompt).not.toContain('so use these recent chat messages')
    expect(prompt).toContain('Start by following the current instruction above.')
  })

  it('keeps transcript reading and continuation subordinate to the instruction', () => {
    const prompt = buildAgentSessionContinuationPrompt(
      {
        ...source,
        transcriptPath: '/tmp/saved-chat.jsonl',
        transcriptTruncated: true
      },
      'full',
      { instruction: 'Respond with READY only. Do not read files or continue the previous task.' }
    )
    if (!prompt) {
      throw new Error('Expected a continuation prompt')
    }

    expect(prompt.startsWith(INSTRUCTED_CONTINUE_OPENING)).toBe(true)
    expect(prompt).not.toContain(CONTINUE_OPENING)
    expect(prompt).not.toContain('Read the recent saved chat history excerpt')
    expect(readAgentSessionContinuationSourceTitle(prompt)).toBe('Fix stale cache')
    expect(
      readAgentSessionContinuationSourceTitle(
        prompt.replace(
          'Session: Fix stale cache',
          'Session: Continue work from the prior Orca session only…'
        )
      )
    ).toBeNull()
  })

  it('does not tell a focused handoff to read an omitted transcript excerpt', () => {
    const prompt = buildAgentSessionContinuationPrompt(
      {
        ...source,
        transcriptPath: '/tmp/saved-chat.jsonl',
        transcriptTruncated: true
      },
      'focused',
      { instruction: 'Summarize the excerpt only. Do not read files.' }
    )
    if (!prompt) {
      throw new Error('Expected a continuation prompt')
    }

    expect(prompt).not.toContain('Read it to recover details omitted above')
    expect(prompt).toContain(
      'A truncated recent saved chat history excerpt is available at this path'
    )
  })
})
