import { act, create } from 'react-test-renderer'
import { expect, it } from 'vitest'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatAskDismissKey } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import {
  type TerminalAskWait,
  mobileNativeChatAskDrafts,
  mobileNativeChatPromptDraftKey
} from './mobile-native-chat-prompt-drafts'
import { useMobileNativeChatAskDismiss } from './use-mobile-native-chat-ask-dismiss'

const ask: AskPrompt = {
  questions: [
    { question: 'Ship it?', multiSelect: false, options: [{ label: 'Yes' }] },
    { question: 'Where?', multiSelect: false, options: [{ label: 'Staging' }] }
  ]
}
const key = mobileNativeChatPromptDraftKey('chat', 'session', nativeChatAskDismissKey(ask))
const typed = { '0': { picks: [-1], other: 'After lunch' } }

function Chat(props: {
  ask: AskPrompt | null
  wait: TerminalAskWait | null
  statusKnown: boolean
}) {
  useMobileNativeChatAskDismiss({
    ...props,
    startedAt: props.wait?.startedAt ?? null,
    draftWait: props.wait,
    scopeKey: 'chat',
    sessionId: 'session',
    sessionKey: 'session',
    observing: true
  })
  return null
}

it('keeps an unsent terminal answer for the wait it was typed in, and only that one', () => {
  const saved = (wait: TerminalAskWait | null) => mobileNativeChatAskDrafts(key, wait)?.saved
  const tree = create(<Chat ask={null} wait={null} statusKnown={false} />)
  const show = (
    shown: AskPrompt | null,
    wait: TerminalAskWait | null,
    statusKnown: boolean
  ): void => {
    act(() => tree.update(<Chat ask={shown} wait={wait} statusKnown={statusKnown} />))
  }

  const initial: TerminalAskWait = { source: 'entry', startedAt: 100, authorityId: 'first' }
  show(ask, initial, true)
  mobileNativeChatAskDrafts(key, initial)?.onChange(typed)

  // A reconnect can read the transcript before the tab's agent status is back.
  show(null, null, false)
  show(ask, null, false)
  expect(saved(null)).toEqual(typed)
  const both = { ...typed, '1': { picks: [0], other: '' } }
  mobileNativeChatAskDrafts(key, null)?.onChange(both, '1')
  // A cold relay can give the same wait a different row timestamp.
  const replay: TerminalAskWait = { source: 'snapshot', startedAt: 120, authorityId: 'second' }
  show(ask, replay, true)
  expect(saved(replay)).toEqual(both)

  // A different wait keeps only answers edited during the handoff.
  show(ask, null, false)
  const pending = mobileNativeChatAskDrafts(key, null)
  pending?.onStep?.(1)
  const next = { ...replay, startedAt: 200 }
  expect(saved(next)).toBeUndefined()
  const edited = { picks: [-1], other: 'Production' }
  pending?.onChange({ ...typed, '1': edited }, '1')
  expect(saved(next)).toEqual({ '1': edited })
  show(ask, next, true)
  expect(saved(null)).toEqual({ '1': edited })
  expect(saved({ ...next, startedAt: 300 })).toBeUndefined()

  show(null, null, true)
  expect(saved(next)).toBeUndefined()
  act(() => tree.unmount())
})
