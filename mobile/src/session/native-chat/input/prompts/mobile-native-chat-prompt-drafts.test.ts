import { expect, it } from 'vitest'
import {
  type TerminalAskWait,
  captureMobileNativeChatAskAnswer,
  claimMobileNativeChatPromptDraft,
  dropMobileNativeChatPromptDraft,
  mobileNativeChatAskDrafts,
  mobileNativeChatPromptDraftKey
} from './mobile-native-chat-prompt-drafts'

it('carries only the answers edited during a handoff to a confirmed repeat', () => {
  const key = mobileNativeChatPromptDraftKey('chat', 'session', 'same questions')
  const draft = (wait: TerminalAskWait | null) => mobileNativeChatAskDrafts(key, wait)!
  const initial: TerminalAskWait = { source: 'entry', startedAt: 100, authorityId: 'first' }
  const replay: TerminalAskWait = { source: 'snapshot', startedAt: 120, authorityId: 'second' }
  const next = { ...replay, startedAt: 200 }
  const first = { '0': { picks: [-1], other: 'After lunch' } }
  const second = { picks: [0], other: '' }
  const both = { ...first, '1': second }
  try {
    draft(initial).onChange(first)
    expect(draft(replay).saved).toEqual(first)
    draft(null).onChange(both, '1')
    claimMobileNativeChatPromptDraft(key, replay)
    expect(draft(replay).saved).toEqual(both)

    draft(null).onStep?.(1)
    expect(draft(next).saved).toBeUndefined()
    const edited = { picks: [-1], other: 'Production' }
    draft(null).onChange({ ...first, '1': edited }, '1')
    claimMobileNativeChatPromptDraft(key, next)
    expect(draft(null).saved).toEqual({ '1': edited })
    expect(draft({ ...next, startedAt: 300 }).saved).toBeUndefined()
  } finally {
    dropMobileNativeChatPromptDraft(key)
  }
})

it('keeps late dictation out of a repeat of the question it was spoken for', () => {
  const key = mobileNativeChatPromptDraftKey('chat', 'session', 'dictated question')
  const asked: TerminalAskWait = { source: 'lead', startedAt: 100 }
  const repeated: TerminalAskWait = { source: 'lead', startedAt: 200 }
  const saved = (wait: TerminalAskWait) => mobileNativeChatAskDrafts(key, wait)!.saved
  try {
    const early = captureMobileNativeChatAskAnswer(key, '0', null, 'Use ', asked)
    expect(early.insert('staging')).toBe(true)
    expect(saved(asked)?.['0']?.other).toBe('Use staging')
    expect(saved(repeated)).toBeUndefined()

    const during = captureMobileNativeChatAskAnswer(key, '0', null, '', asked)
    const typed = { '0': { picks: [-1], other: 'Typed later ' } }
    mobileNativeChatAskDrafts(key)!.onChange(typed, '0')
    expect(during.insert('staging')).toBe(false)
    expect(saved(asked)).toEqual(typed)
    expect(saved(repeated)).toEqual(typed)

    // A card on screen takes the words again once its wait is confirmed.
    expect(mobileNativeChatAskDrafts(key)!.takesDictation).toBe(false)
    claimMobileNativeChatPromptDraft(key, asked)
    expect(mobileNativeChatAskDrafts(key, asked)!.takesDictation).toBe(true)
    expect(during.owns?.()).toBe(true)
    expect(during.insert('staging')).toBe(true)
    expect(saved(asked)?.['0']?.other).toBe('Typed later staging')

    // Typing in the gap keeps the card, and its answer, on screen for the next wait.
    const update: TerminalAskWait = { source: 'update', startedAt: 100 }
    const replay: TerminalAskWait = { source: 'snapshot', startedAt: 200, authorityId: 'second' }
    for (const [before, after, owned] of [
      [asked, repeated, false],
      [update, { ...update, startedAt: 200 }, false],
      [update, { ...update }, true],
      [update, replay, true]
    ] as const) {
      dropMobileNativeChatPromptDraft(key)
      const carried = captureMobileNativeChatAskAnswer(key, '0', null, '', before)
      mobileNativeChatAskDrafts(key)!.onChange(typed, '0')
      claimMobileNativeChatPromptDraft(key, after)
      expect(mobileNativeChatAskDrafts(key, after)!.takesDictation).toBe(true)
      expect(carried.owns?.()).toBe(owned)
      expect(saved(after)).toEqual(typed)
    }

    // A key press can reach the draft before the new wait is claimed.
    dropMobileNativeChatPromptDraft(key)
    const unclaimed = captureMobileNativeChatAskAnswer(key, '0', null, '', update)
    mobileNativeChatAskDrafts(key)!.onChange(typed, '0')
    const next = { ...update, startedAt: 200 }
    const more = { '0': { picks: [-1], other: 'Typed later still' } }
    mobileNativeChatAskDrafts(key, next)!.onChange(more, '0')
    claimMobileNativeChatPromptDraft(key, next)
    expect(unclaimed.owns?.()).toBe(false)
    expect(saved(next)).toEqual(more)
    dropMobileNativeChatPromptDraft(key)

    const late = captureMobileNativeChatAskAnswer(key, '0', null, 'Use ', asked)
    claimMobileNativeChatPromptDraft(key, repeated)
    expect(late.insert('production')).toBe(false)
    expect(saved(repeated)).toBeUndefined()
  } finally {
    dropMobileNativeChatPromptDraft(key)
  }
})
