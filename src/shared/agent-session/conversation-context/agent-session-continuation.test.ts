import { expect, it } from 'vitest'
import { buildAgentSessionContinuationPrompt } from './agent-session-continuation'

const source = {
  sourceAgent: null,
  sourceKind: 'chat' as const,
  capturedText: 'A prior session investigated an issue.',
  sourceLabel: null,
  sourceTitle: null,
  sourceWorkingDirectory: null,
  transcriptPath: null,
  transcriptTruncated: false,
  lastPrompt: null,
  lastAssistantMessage: null
}

it('asks for verification-aware status when continuing', () => {
  const prompt = buildAgentSessionContinuationPrompt(source, 'focused')
  expect(prompt).toContain('pending checks or approvals, and the next step')
  expect(prompt).toContain('Distinguish current evidence from historical claims')
  expect(prompt).toContain('mark anything not rechecked as unverified')
  expect(prompt).toContain('If work remains, continue it.')
})

it('keeps a new user message in control', () => {
  const prompt = buildAgentSessionContinuationPrompt(source, 'focused', true)
  expect(prompt).toContain('Use the current user message for instructions.')
  expect(prompt).not.toContain('Briefly state where the previous session stopped')
})

it('includes the handoff guidance with full context', () => {
  const prompt = buildAgentSessionContinuationPrompt(
    { ...source, transcriptPath: 'session.jsonl' },
    'full'
  )
  expect(prompt).toContain('pending checks or approvals, and the next step')
  expect(prompt).toContain('mark anything not rechecked as unverified')
})
