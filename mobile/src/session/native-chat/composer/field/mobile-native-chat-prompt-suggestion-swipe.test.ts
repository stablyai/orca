import { describe, expect, it } from 'vitest'
import {
  activeComposerPromptSuggestion,
  promptSuggestionSwipeProgress,
  promptSuggestionSwipeShift,
  shouldCommitPromptSuggestionSwipe
} from './mobile-native-chat-prompt-suggestion-swipe'

const IDLE = {
  promptSuggestion: 'Run the tests to verify the fix',
  value: '',
  attachmentCount: 0,
  isAttaching: false,
  editing: false,
  goalActive: false,
  menuOpen: false,
  disabled: false,
  offline: false,
  sendDisabled: false,
  sending: false,
  micLive: false,
  hasDictationPreview: false,
  hasStop: false
}

describe('shouldCommitPromptSuggestionSwipe', () => {
  it('commits on rightward threshold or fast flick, never on edge/leftward/cancelled drags', () => {
    const swipe = (
      translationX: number,
      velocityX: number,
      phase: 'update' | 'end',
      success = true,
      startedAtEdge = false
    ) =>
      shouldCommitPromptSuggestionSwipe({ translationX, velocityX, phase, success, startedAtEdge })

    expect(swipe(40, 80, 'update')).toBe(true)
    expect(swipe(20, 500, 'end', true)).toBe(true)
    expect(swipe(28, 120, 'end', true)).toBe(false)
    expect(swipe(48, 600, 'end', false)).toBe(false)
    expect(swipe(60, 800, 'update', true, true)).toBe(false)
    expect(swipe(-50, -600, 'end', true)).toBe(false)
    expect(promptSuggestionSwipeProgress(-20)).toBe(0)
    expect(promptSuggestionSwipeShift(-20)).toBe(0)
    expect(promptSuggestionSwipeShift(100)).toBe(22)
  })
})

describe('activeComposerPromptSuggestion', () => {
  it('shows only when the composer is empty, idle, and unobstructed', () => {
    expect(activeComposerPromptSuggestion(IDLE)).toBe('Run the tests to verify the fix')
    expect(activeComposerPromptSuggestion({ ...IDLE, value: 'Draft' })).toBeUndefined()
    expect(activeComposerPromptSuggestion({ ...IDLE, attachmentCount: 1 })).toBeUndefined()
    expect(activeComposerPromptSuggestion({ ...IDLE, editing: true })).toBeUndefined()
    expect(activeComposerPromptSuggestion({ ...IDLE, goalActive: true })).toBeUndefined()
    expect(activeComposerPromptSuggestion({ ...IDLE, menuOpen: true })).toBeUndefined()
    expect(activeComposerPromptSuggestion({ ...IDLE, offline: true })).toBeUndefined()
    expect(activeComposerPromptSuggestion({ ...IDLE, sending: true })).toBeUndefined()
    expect(activeComposerPromptSuggestion({ ...IDLE, hasStop: true })).toBeUndefined()
    expect(activeComposerPromptSuggestion({ ...IDLE, promptSuggestion: '   ' })).toBeUndefined()
  })
})
