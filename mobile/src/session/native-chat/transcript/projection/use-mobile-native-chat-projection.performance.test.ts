// Guards #97925: once a refusal is hidden, a streamed reply must not filter the whole transcript again.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { mobileNativeChatRowTail } from './mobile-native-chat-row-tail'
import { useMobileNativeChatProjection } from './use-mobile-native-chat-projection'

const SCOPE: readonly unknown[] = []
const message = (id: string, text = id): NativeChatMessage => ({
  id,
  role: id === 'reply' ? 'assistant' : 'user',
  timestamp: 1,
  source: 'transcript',
  blocks: [{ type: 'text', text }]
})

it.each([300, 3_000])('looks at one row per change of the last of %i rows', (count) => {
  const history = Array.from({ length: count - 1 }, (_, index) => message(`m${index}`))
  let looks = 0
  const hidden = new Set(['m1'])
  hidden.has = (id) => (looks++, Set.prototype.has.call(hidden, id))
  let shown: NativeChatMessage[] = []
  function Harness({ rows }: { rows: NativeChatMessage[] }) {
    shown = useMobileNativeChatProjection(rows, 'claude', SCOPE, true, hidden)
    return null
  }
  const at = (text: string) =>
    createElement(Harness, { rows: [...history, message('reply', text)] })
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(at('0'))
  })
  looks = 0
  const updates = 100
  for (let i = 1; i <= updates; i++) {
    const before = shown
    act(() => renderer.update(at(String(i))))
    expect(mobileNativeChatRowTail(shown)?.from.deref()).toBe(before)
  }
  expect(looks).toBeLessThanOrEqual(updates)
  expect(shown.map(({ id }) => id)).toEqual(
    [...history.map(({ id }) => id), 'reply'].filter((id) => id !== 'm1')
  )
  expect(shown.at(-1)?.blocks).toEqual([{ type: 'text', text: String(updates) }])

  act(() => renderer.update(createElement(Harness, { rows: [message('m1'), message('m0')] })))
  expect(shown.map(({ id }) => id)).toEqual(['m0'])
  act(() => renderer.unmount())
})
