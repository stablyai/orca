// The copy text behind Copy message and context-menu Reply: an automation result quotes its
// full run result (its block text is only the first line), and a result with no words quotes none.
import { describe, expect, it } from 'vitest'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../shared/native-chat/native-chat-types'
import {
  AUTOMATION_RESULT_NOTE_PRESENTATION,
  automationResultNoteText,
  makeAutomationResultNote,
  type AutomationResultNote
} from '../../../../../../shared/bots/bot-automation-result-note'
import { nativeChatRowCopyText } from './native-chat-message-copy-text'

const RESULT = 'Three advisories and two stale branches.\nSecond line: act on the first.'

function note(overrides: Partial<AutomationResultNote> = {}): AutomationResultNote {
  return {
    ...makeAutomationResultNote({
      automationId: 'auto-1',
      automationName: 'Weekly digest',
      botName: 'Atlas',
      runId: 'run-1',
      trigger: 'schedule',
      outcome: 'finished',
      result: RESULT,
      at: 1
    }),
    ...overrides
  }
}

function message(blocks: NativeChatBlock[]): NativeChatMessage {
  return { id: 'm-1', role: 'system', blocks, timestamp: 1, source: 'transcript' }
}

function automationMessage(given: AutomationResultNote): NativeChatMessage {
  return message([
    {
      type: 'text',
      text: automationResultNoteText(given),
      presentation: AUTOMATION_RESULT_NOTE_PRESENTATION,
      automationResult: given
    }
  ])
}

describe('automation result copy text', () => {
  it('is the full run result, not the block first line', () => {
    expect(nativeChatRowCopyText(automationMessage(note()))).toBe(RESULT)
  })

  it('is empty for an empty or whitespace-only result, so no Reply is offered', () => {
    expect(nativeChatRowCopyText(automationMessage(note({ result: '' })))).toBe('')
    expect(nativeChatRowCopyText(automationMessage(note({ result: '  \n ' })))).toBe('')
  })

  it('leaves an ordinary message copy text as its own words', () => {
    expect(nativeChatRowCopyText(message([{ type: 'text', text: 'Weekly digest finished' }]))).toBe(
      'Weekly digest finished'
    )
  })
})
