// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useNativeChatLiveTurnAnswered } from './native-chat-transcript-tail-row'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'

/** Turn-key reads made by each streamed frame after the first render, for a chat this many turns long. */
function readsPerStreamedFrame(historyTurns: number): { frames: number; answered: boolean } {
  const rows: Pick<NativeChatMessage, 'role'>[] = []
  const keys: string[] = []
  for (let turn = 0; turn < historyTurns; turn += 1) {
    rows.push({ role: 'user' }, { role: 'assistant' })
    keys.push(`u${turn}`, `u${turn}`)
  }
  rows.push({ role: 'user' })
  keys.push('live')
  let reads = 0
  const turnKeys = new Proxy(keys, {
    get(target, prop) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        reads += 1
        return target[Number(prop)]
      }
      return prop === 'length' ? target.length : undefined
    }
  })
  const hook = renderHook(() => useNativeChatLiveTurnAnswered(rows, turnKeys, 'live'))
  reads = 0
  // A streamed frame re-renders with the same saved rows and turn keys.
  for (let frame = 0; frame < 5; frame += 1) {
    hook.rerender()
  }
  return { frames: reads, answered: hook.result.current }
}

it('reads no rows on streamed frames, however long the chat', () => {
  expect(readsPerStreamedFrame(10)).toEqual({ frames: 0, answered: false })
  expect(readsPerStreamedFrame(10_000)).toEqual({ frames: 0, answered: false })
})
