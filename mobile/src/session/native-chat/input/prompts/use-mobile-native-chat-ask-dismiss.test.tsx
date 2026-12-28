import { act, create } from 'react-test-renderer'
import { expect, it } from 'vitest'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatAskDismissKey } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import {
  mobileNativeChatAskDrafts,
  mobileNativeChatPromptDraftKey
} from './mobile-native-chat-prompt-drafts'
import { useMobileNativeChatAskDismiss } from './use-mobile-native-chat-ask-dismiss'

const ask: AskPrompt = {
  questions: [{ question: 'Ship it?', multiSelect: false, options: [{ label: 'Yes' }] }]
}
const key = mobileNativeChatPromptDraftKey('chat', 'session', nativeChatAskDismissKey(ask))
const typed = { '0': { picks: [-1], other: 'After lunch' } }

function Chat(props: { ask: AskPrompt | null; startedAt: number | null; statusKnown: boolean }) {
  useMobileNativeChatAskDismiss({
    ...props,
    scopeKey: 'chat',
    sessionId: 'session',
    sessionKey: 'session',
    observing: true
  })
  return null
}

it('moves a draft to the new wait only when its answer was edited before that start arrived', () => {
  const editKey = mobileNativeChatPromptDraftKey('chat', 'session-edit', 'rev')
  const firstWait = { '0': { picks: [0], other: 'first wait' } }
  const edited = { '0': { picks: [1], other: 'edited while start unknown' } }
  mobileNativeChatAskDrafts(editKey, 100)?.onChange(firstWait)
  mobileNativeChatAskDrafts(editKey, null)?.onStep?.(1)
  expect(mobileNativeChatAskDrafts(editKey, 200)?.saved).toBeUndefined()

  mobileNativeChatAskDrafts(editKey, null)?.onChange(edited)
  expect(mobileNativeChatAskDrafts(editKey, 200)?.saved).toEqual(edited)
})

it('keeps an unsent terminal answer for the wait it was typed in, and only that one', () => {
  const saved = (startedAt: number | null) => mobileNativeChatAskDrafts(key, startedAt)?.saved
  const tree = create(<Chat ask={null} startedAt={null} statusKnown={false} />)
  const show = (shown: AskPrompt | null, startedAt: number | null, statusKnown: boolean): void => {
    act(() => tree.update(<Chat ask={shown} startedAt={startedAt} statusKnown={statusKnown} />))
  }

  show(ask, 100, true)
  mobileNativeChatAskDrafts(key, 100)?.onChange(typed)

  // A reconnect can read the transcript before the tab's agent status is back.
  show(null, null, false)
  show(ask, null, false)
  expect(saved(null)).toEqual(typed)
  const edited = { '0': { picks: [-1], other: 'After dinner' } }
  mobileNativeChatAskDrafts(key, null)?.onChange(edited)
  show(ask, 100, true)
  expect(saved(100)).toEqual(edited)

  // Answered elsewhere and asked again while another tab was open.
  expect(saved(200)).toBeUndefined()

  show(null, null, true)
  expect(saved(100)).toBeUndefined()
  act(() => tree.unmount())
})
