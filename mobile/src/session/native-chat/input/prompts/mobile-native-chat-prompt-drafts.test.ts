import type { ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'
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

it('brings a half-made answer back on a new page, only to the question it was made for', async () => {
  const question = (labels: string[]): AgentJournalQuestion[] => [
    {
      id: 'q',
      question: 'Which rule?',
      multiSelect: false,
      options: labels.map((label) => ({ id: label, label }))
    }
  ]
  const key = mobileNativeChatPromptDraftKey('chat', 'item', 1)
  const answer = { '0': { picks: [-1], other: 'Before tax, except gift cards' } }
  const device = new Map<string, string>()
  /** The card on a page of its own, which knows only what the last one saved. */
  const openCard = async (questions: AgentJournalQuestion[]) => {
    vi.resetModules()
    const { createElement } = await import('react')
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
        for (const op of ops) {
          if (op.value === null) {
            device.delete(op.key)
          } else {
            device.set(op.key, op.value)
          }
        }
        return { written: true }
      }
    })
    const page = await import('./mobile-native-chat-prompt-drafts')
    let card!: ReturnType<typeof page.useMobileStructuredAskDrafts>
    let rendered!: ReactTestRenderer
    function Card() {
      card = page.useMobileStructuredAskDrafts(key, questions)
      return null
    }
    await act(async () => {
      rendered = create(createElement(Card))
    })
    return {
      saved: () => card.drafts?.saved,
      step: () => card.drafts?.step,
      goTo: (step: number) => act(async () => card.drafts?.onStep?.(step)),
      answer: () => act(async () => card.drafts?.onChange(answer, '0')),
      accept: () => act(async () => page.dropMobileNativeChatPromptDraft(key)),
      close: async () => {
        await vi.waitFor(() =>
          expect(device.size).toBe(card.drafts?.saved || card.drafts?.step ? 1 : 0)
        )
        act(() => rendered.unmount())
      }
    }
  }

  const first = await openCard(question(['Before', 'After']))
  await first.answer()
  await first.close()

  const changed = await openCard(question(['After', 'Before']))
  expect(changed.saved()).toBeUndefined()

  const again = await openCard(question(['Before', 'After']))
  expect(again.saved()).toEqual(answer)
  await again.accept()
  await again.close()

  const answered = await openCard(question(['Before', 'After']))
  expect(answered.saved()).toBeUndefined()
  await answered.goTo(1)
  await answered.close()
  expect((await openCard(question(['Before', 'After']))).step()).toBe(1)
})
