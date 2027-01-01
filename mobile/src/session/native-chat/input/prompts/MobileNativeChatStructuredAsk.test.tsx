import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'
import { publishPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import type { AskDictation } from './MobileNativeChatAskOtherInput'
import { MobileNativeChatStructuredAsk } from './MobileNativeChatStructuredAsk'
import {
  captureMobileNativeChatAskAnswer,
  mobileNativeChatPromptDraftKey
} from './mobile-native-chat-prompt-drafts'

const shown = vi.hoisted((): { dictation?: AskDictation | null } => ({}))
vi.mock('./MobileNativeChatAsk', () => ({
  MobileNativeChatAsk: (props: { dictation?: AskDictation | null }) => {
    shown.dictation = props.dictation
    return null
  }
}))

it('saves words that land after the question closed, as typed ones are', async () => {
  const device = new Map<string, string>()
  publishPageDeviceStore({
    available: () => true,
    read: async (_table, keys) => ({
      status: 'ok',
      values: keys.map((name) => device.get(name) ?? null)
    }),
    write: async (_table, ops) => {
      ops.forEach(({ key, value }) => value !== null && device.set(key, value))
      return { written: true }
    }
  })
  const draftKey = mobileNativeChatPromptDraftKey('chat', 'item', 1)
  const questions: AgentJournalQuestion[] = [
    { id: 'q', question: 'Which rule?', multiSelect: false, options: [] }
  ]
  const dictation: AskDictation = {
    mic: {},
    scopePrefix: 'ask',
    activeQuestionKey: '0',
    captureAway: (question, anchor, typed) =>
      captureMobileNativeChatAskAnswer(draftKey, question, anchor, typed, null)
  }
  let card!: ReactTestRenderer
  await act(async () => {
    card = create(
      <MobileNativeChatStructuredAsk
        {...{ questions, draftKey, dictation }}
        onAnswer={async () => true}
      />
    )
  })
  const writer = shown.dictation!.captureAway!('0', null, '')
  act(() => card.unmount())

  expect(writer.insert('Before tax')).toBe(true)
  await vi.waitFor(() => expect(device.size).toBe(1))
})
