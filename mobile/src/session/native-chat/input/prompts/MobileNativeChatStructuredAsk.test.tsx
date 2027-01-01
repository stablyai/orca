import type { ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AskDictation } from './MobileNativeChatAskOtherInput'
import type { MobileNativeChatAskDrafts } from './use-mobile-native-chat-ask-answers'

const shown = vi.hoisted(
  (): { dictation?: AskDictation | null; drafts?: MobileNativeChatAskDrafts } => ({})
)
vi.mock('./MobileNativeChatAsk', () => ({
  MobileNativeChatAsk: (props: typeof shown) => {
    Object.assign(shown, { dictation: props.dictation, drafts: props.drafts })
    return null
  }
}))

const questions: AgentJournalQuestion[] = [
  { id: 'q', question: 'Which rule?', multiSelect: false, options: [], freeTextQuestionId: 'q' }
]
const typed = (other: string) => ({ '0': { picks: [-1], other } })

it('saves words that land after the question closed, but never over a later question', async () => {
  const device = new Map<string, string>()
  /** A page of its own, which knows only what the last one saved. */
  const openPage = async () => {
    vi.resetModules()
    const { act, create } = await import('react-test-renderer')
    const { publishPageDeviceStore } =
      await import('../../../../mobile-web-shell/bridge/page-storage/page-device-store')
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
    const { MobileNativeChatStructuredAsk } = await import('./MobileNativeChatStructuredAsk')
    const page = await import('./mobile-native-chat-prompt-drafts')
    const open = async (item: string) => {
      const draftKey = page.mobileNativeChatPromptDraftKey('chat', item, 1)
      const dictation: AskDictation = {
        mic: {},
        scopePrefix: 'ask',
        activeQuestionKey: '0',
        captureAway: (question, anchor, text) =>
          page.captureMobileNativeChatAskAnswer(draftKey, question, anchor, text, null)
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
      return { ...shown, close: () => act(() => card.unmount()) }
    }
    return { open, forget: () => page.retireMobileNativeChatPromptDrafts('chat', () => []) }
  }
  const settled = async (change: () => unknown) => {
    const before = [...device.values()].join()
    change()
    await vi.waitFor(() => expect([...device.values()].join()).not.toBe(before))
  }

  const firstPage = await openPage()
  const first = await firstPage.open('first')
  await settled(() => first.drafts!.onChange(typed('Before '), '0'))
  const words = first.dictation!.captureAway!('0', null, 'Before ')
  first.close()
  await settled(() => expect(words.insert('tax')).toBe(true))

  const secondPage = await openPage()
  const again = await secondPage.open('first')
  expect(again.drafts!.saved).toEqual(typed('Before tax'))
  const late = again.dictation!.captureAway!('0', null, 'Before tax')
  again.close()
  const later = await secondPage.open('second')
  later.drafts!.onChange(typed('Blue'), '0')
  later.close()
  expect(late.insert(' only')).toBe(true)
  // Out of memory, an answer comes back from the row alone.
  secondPage.forget()
  expect((await secondPage.open('second')).drafts!.saved).toEqual(typed('Blue'))
})
