import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  decodeAntigravityTranscriptRecord,
  isAntigravityAttemptDiscardRecord
} from '../../native-chat/transcript-decoding/transcript-line-decoders-antigravity'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import {
  createTranscriptOverlay,
  materializeTranscriptTurns,
  recordTranscriptAttemptDiscard,
  recordTranscriptStep
} from './antigravity-transcript-turn-overlay'
import type { DecodedAntigravityStep } from './antigravity-transcript-turn-matching'

const step = (
  recordId: string,
  role: 'user' | 'assistant',
  text: string,
  failedAttempt?: true
): DecodedAntigravityStep => {
  const body: AgentJournalItemBody = { kind: 'message', role, blocks: [{ type: 'text', text }] }
  return {
    recordId,
    role,
    body,
    bodyDigest: digestAntigravityText(JSON.stringify(body)),
    fullText: text,
    boundedText: text,
    ...(failedAttempt ? { failedAttempt } : {})
  }
}

const modelRecord = (stepIndex: number, status: string, content: string) => ({
  step_index: stepIndex,
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  status,
  content
})

describe('explicit attempt discard', () => {
  it('recognizes failed planner steps and SYSTEM ERROR_MESSAGE discards', () => {
    expect(decodeAntigravityTranscriptRecord(modelRecord(2, 'ERROR', 'Blue'))?.failedAttempt).toBe(
      true
    )
    expect(decodeAntigravityTranscriptRecord(modelRecord(4, 'DONE', 'Blue'))?.failedAttempt).toBe(
      undefined
    )
    expect(
      isAntigravityAttemptDiscardRecord({ step_index: 3, source: 'SYSTEM', type: 'ERROR_MESSAGE' })
    ).toBe(true)
    expect(
      isAntigravityAttemptDiscardRecord({ step_index: 5, source: 'SYSTEM', type: 'SYSTEM_MESSAGE' })
    ).toBe(false)
  })

  it('keeps only the successful retry after the failed attempt is discarded', () => {
    const overlay = createTranscriptOverlay()
    recordTranscriptStep(overlay, step('step:0', 'user', 'Say a color'))
    recordTranscriptStep(overlay, step('step:2', 'assistant', 'Blue', true))
    recordTranscriptAttemptDiscard(overlay)
    recordTranscriptStep(overlay, step('step:4', 'assistant', 'Blue'))
    const turns = materializeTranscriptTurns(overlay)
    expect(turns).toHaveLength(1)
    expect(turns[0]!.assistants.map((s) => s.recordId)).toEqual(['step:4'])
    expect(turns[0]!.hasAssistText).toBe(true)
  })

  it('keeps a failed partial reply the provider never discarded', () => {
    const overlay = createTranscriptOverlay()
    recordTranscriptStep(overlay, step('step:0', 'user', 'Say a color'))
    recordTranscriptStep(overlay, step('step:2', 'assistant', 'Blu', true))
    const turns = materializeTranscriptTurns(overlay)
    expect(turns[0]!.assistants.map((s) => s.recordId)).toEqual(['step:2'])
    expect(turns[0]!.hasAssistText).toBe(true)
  })

  it('keeps earlier replies in the same turn', () => {
    const overlay = createTranscriptOverlay()
    recordTranscriptStep(overlay, step('step:0', 'user', 'Inspect and reply'))
    recordTranscriptStep(overlay, step('step:1', 'assistant', 'Inspecting.'))
    recordTranscriptStep(overlay, step('step:2', 'assistant', 'Blue draft', true))
    recordTranscriptAttemptDiscard(overlay)
    recordTranscriptStep(overlay, step('step:4', 'assistant', 'Blue final'))
    expect(materializeTranscriptTurns(overlay)[0]!.assistants.map((s) => s.recordId)).toEqual([
      'step:1',
      'step:4'
    ])
  })
})
