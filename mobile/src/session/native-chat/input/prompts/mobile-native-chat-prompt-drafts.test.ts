import type { ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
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
      answer: (given = answer) => act(async () => card.drafts?.onChange(given, '0')),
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

  const prefilled = question([]).map((asked) => ({
    ...asked,
    freeTextInput: { initialValue: 'main' }
  }))
  const emptied = { '0': { picks: [], other: '' } }
  const cleared = await openCard(prefilled)
  await cleared.answer(emptied)
  await cleared.close()
  const reopened = await openCard(prefilled)
  expect(reopened.saved()).toEqual(emptied)
  await reopened.accept()
  await reopened.close()

  const answered = await openCard(question(['Before', 'After']))
  expect(answered.saved()).toBeUndefined()
  await answered.goTo(1)
  await answered.close()
  expect((await openCard(question(['Before', 'After']))).step()).toBe(1)
})

it('shows every question of a chat whose device store stopped replying', async () => {
  vi.resetModules()
  vi.useFakeTimers()
  try {
    const { createElement } = await import('react')
    const { act, create } = await import('react-test-renderer')
    const { publishPageDeviceStore } =
      await import('../../../../mobile-web-shell/bridge/page-storage/page-device-store')
    const page = await import('./mobile-native-chat-prompt-drafts')
    const questions: AgentJournalQuestion[] = [
      { id: 'q', question: 'Which rule?', multiSelect: false, options: [] }
    ]
    const answer = { '0': { picks: [-1], other: 'Before tax' } }
    let answerRead = (): void => {}
    const write = vi.fn(() => new Promise<never>(() => {}))
    publishPageDeviceStore({
      available: () => true,
      read: (_table, keys) =>
        new Promise((resolve) => {
          answerRead = () => resolve({ status: 'ok', values: keys.map(() => null) })
        }),
      write
    })
    const mount = async (item: string) => {
      const key = page.mobileNativeChatPromptDraftKey('chat', item, 1)
      const shown: ReturnType<typeof page.useMobileStructuredAskDrafts>[] = []
      function Card() {
        shown.push(page.useMobileStructuredAskDrafts(key, questions))
        return null
      }
      let rendered!: ReactTestRenderer
      await act(async () => {
        rendered = create(createElement(Card))
      })
      return { shown, close: () => act(() => rendered.unmount()) }
    }

    const unread = await mount('first')
    expect(unread.shown.at(-1)?.ready).toBe(false)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(unread.shown.at(-1)?.ready).toBe(true)
    await act(async () => answerRead())
    unread.close()

    const first = await mount('first')
    await act(async () => first.shown.at(-1)?.drafts?.onChange(answer, '0'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(write).toHaveBeenCalledOnce()
    first.close()

    const again = await mount('first')
    expect(again.shown[0]).toMatchObject({ ready: true, drafts: { saved: answer } })
    again.close()
    // Out of memory, the answer comes from the row the page has already read.
    page.retireMobileNativeChatPromptDrafts('chat', () => [])
    const restored = await mount('first')
    expect(restored.shown[0]).toMatchObject({ ready: true, drafts: { saved: answer } })
    await act(async () => restored.shown.at(-1)?.drafts?.onStep?.(1))
    expect(restored.shown.at(-1)?.drafts).toMatchObject({ saved: answer })
    const other = await mount('second')
    expect(other.shown[0]?.ready).toBe(true)
    expect(other.shown[0]?.drafts?.saved).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('sends dictated words to the clipboard once the question is over in Terminal view', async () => {
  const { createElement } = await import('react')
  const { act, create } = await import('react-test-renderer')
  const page = await import('./mobile-native-chat-prompt-drafts')
  const key = page.mobileNativeChatPromptDraftKey('chat', 'session', 'terminal question')
  const words = page.captureMobileNativeChatAskAnswer(key, '0', null, '', {
    source: 'lead',
    startedAt: 100
  })
  const status: AgentStatusEntry = {
    state: 'working',
    prompt: '',
    updatedAt: 200,
    stateStartedAt: 200,
    paneKey: 'pane',
    stateHistory: []
  }
  function Terminal() {
    page.useClaimTerminalAskDraft('chat', status)
    return null
  }
  let rendered!: ReactTestRenderer
  await act(async () => {
    rendered = create(createElement(Terminal))
  })
  expect(words.insert('staging')).toBe(false)
  act(() => rendered.unmount())
  page.dropMobileNativeChatPromptDraft(key)
})

it('keeps late words out of a terminal question no live wait has confirmed', async () => {
  const { createElement } = await import('react')
  const { act, create } = await import('react-test-renderer')
  const page = await import('./mobile-native-chat-prompt-drafts')
  const { useMobileNativeChatAskAnswers } = await import('./use-mobile-native-chat-ask-answers')
  const { useMobileNativeChatAskDictation } = await import('./use-mobile-native-chat-ask-dictation')
  const prompt: AskPrompt = {
    questions: [{ question: 'Where?', options: [], multiSelect: false }]
  }
  const key = page.mobileNativeChatAskDraftKey('chat', 'session', prompt)!
  const saved = () => page.mobileNativeChatAskDrafts(key)!.saved?.['0']?.other
  let dictation: ReturnType<typeof useMobileNativeChatAskDictation> = null
  function Mic({ ask }: { ask: AskPrompt }) {
    const chat = { sendSurfaceId: 'chat', sessionId: 'session' }
    dictation = useMobileNativeChatAskDictation(chat, { onMicPress: () => {} }, { ask })
    return null
  }
  const capture = async (ask = prompt) => {
    await act(async () => {
      create(createElement(Mic, { ask }))
    })
    return dictation!.captureAway!('0', null, '')
  }
  function Card() {
    useMobileNativeChatAskAnswers(prompt, undefined, ['0'], page.mobileNativeChatAskDrafts(key))
    return null
  }
  let card: ReactTestRenderer | undefined
  try {
    const unseen = await capture()
    expect(unseen.owns?.()).toBe(false)
    expect(unseen.insert('staging')).toBe(false)
    expect(saved()).toBeUndefined()

    await act(async () => {
      card = create(createElement(Card))
    })
    const shown = await capture()
    expect(shown.owns?.()).toBe(true)
    act(() => expect(shown.insert('staging')).toBe(true))
    expect(saved()).toBe('staging')
    act(() => card?.unmount())
    expect(shown.insert('late')).toBe(false)
    expect(saved()).toBe('staging')

    // A live wait confirms the question; its end is then seen in Terminal view too.
    const confirmed = await capture()
    page.claimMobileNativeChatPromptDraft(key, { source: 'lead', startedAt: 100 })
    expect(confirmed.insert('again')).toBe(true)

    // The agent doesn't wait on an async question, so its draft takes late words as before.
    const async = await capture({ ...prompt, replyAsMessage: true })
    expect(async.insert('staging')).toBe(true)
  } finally {
    page.dropMobileNativeChatPromptDraft(key)
    page.dropMobileNativeChatPromptDraft(
      page.mobileNativeChatAskDraftKey('chat', 'session', { ...prompt, replyAsMessage: true })!
    )
  }
})
