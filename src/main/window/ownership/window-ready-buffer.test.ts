import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { createWindowReadyBuffer } from './window-ready-buffer'

function fakeRenderer(): WebContents & EventEmitter {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the buffer reads only id, isLoadingMainFrame and lifecycle events.
  return Object.assign(new EventEmitter(), {
    id: 7,
    isLoadingMainFrame: () => false
  }) as unknown as WebContents & EventEmitter
}

describe('createWindowReadyBuffer', () => {
  it('holds a send to a reloaded renderer until it pulls again', () => {
    const buffer = createWindowReadyBuffer<string>(30_000)
    const renderer = fakeRenderer()
    const sent: string[] = []
    expect(buffer.consume(renderer)).toBeNull()

    buffer.deliver(renderer, 'first', () => sent.push('first'))
    expect(sent).toEqual(['first'])

    renderer.emit('did-navigate')
    buffer.deliver(renderer, 'second', () => sent.push('second'))
    expect(sent).toEqual(['first'])
    expect(buffer.consume(renderer)).toBe('second')
    expect(buffer.consume(renderer)).toBeNull()
  })
})
