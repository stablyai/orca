// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createMacHangulSendChord } from './mac-hangul-send-chord'

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'

afterEach(() => vi.restoreAllMocks())

// happy-dom takes no timeStamp and drops a composition's data.
function eventWith<E extends Event>(event: E, fields: { timeStamp: number; data?: string }): E {
  for (const [name, value] of Object.entries(fields)) {
    Object.defineProperty(event, name, { value })
  }
  return event
}

function composer(userAgent: string) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  const target = document.createElement('div')
  const chord = createMacHangulSendChord()
  const sent: string[] = []
  let draft = '대'
  target.addEventListener('keydown', (event) => {
    if (!chord.ownsKeyDown(event) && !event.isComposing) {
      sent.push(`${event.shiftKey ? 'shift+' : ''}${draft}`)
    }
  })
  return {
    sent,
    press: (at: number, init: KeyboardEventInit) =>
      target.dispatchEvent(
        eventWith(new KeyboardEvent('keydown', { key: 'Enter', ...init }), { timeStamp: at })
      ),
    commit: async (at: number, data: string) => {
      target.addEventListener(
        'compositionend',
        (event) => chord.replayAfterCommit(event, () => (draft = `대${data}`)),
        { once: true }
      )
      target.dispatchEvent(
        eventWith(new CompositionEvent('compositionend'), { timeStamp: at, data })
      )
      await Promise.resolve()
    }
  }
}

const composingChord = { metaKey: true, isComposing: true }

it('sends the committed Hangul once, even when macOS delivers the same press again', async () => {
  const { sent, press, commit } = composer(MAC)
  press(1, composingChord)
  expect(sent).toEqual([])
  await commit(2, '화')
  press(1, { metaKey: true })
  expect(sent).toEqual(['대화'])

  press(3, { ...composingChord, shiftKey: true })
  await commit(4, '화')
  expect(sent).toEqual(['대화', 'shift+대화'])
  press(5, { metaKey: true })
  expect(sent).toHaveLength(3)
})

it('sends its own replay even when the clock has not passed the press', async () => {
  const { sent, press, commit } = composer(MAC)
  press(Number.MAX_SAFE_INTEGER, composingChord)
  await commit(Number.MAX_SAFE_INTEGER, '화')
  expect(sent).toEqual(['대화'])
})

it.each([
  ['plain Enter', MAC, { isComposing: true }, '화', 2],
  ['Shift+Enter', MAC, { isComposing: true, shiftKey: true }, '화', 2],
  ['a held chord', MAC, { ...composingChord, repeat: true }, '화', 2],
  ['Hanja', MAC, composingChord, '漢', 2],
  ['Kana', MAC, composingChord, 'にほん', 2],
  ['Latin', MAC, composingChord, 'nihao', 2],
  ['a cancelled composition', MAC, composingChord, '', 2],
  ['a commit from a later act', MAC, composingChord, '화', 200],
  ['Windows', 'Windows NT 10.0', { isComposing: true, ctrlKey: true }, '화', 2],
  ['Linux', 'X11; Linux x86_64', { isComposing: true, ctrlKey: true }, '화', 2]
])('never sends for %s', async (_case, userAgent, init, data, committedAt) => {
  const { sent, press, commit } = composer(userAgent)
  press(1, init)
  await commit(committedAt, data)
  expect(sent).toEqual([])
})
