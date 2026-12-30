import { expect, it } from 'vitest'
import {
  type TerminalAskWait,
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
