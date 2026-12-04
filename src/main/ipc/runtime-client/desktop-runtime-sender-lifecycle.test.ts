import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { DesktopRuntimeSenderLifecycle } from './desktop-runtime-sender-lifecycle'

/** A window's WebContents as the lifecycle sees it: an id and its document events. */
function sender(id: number) {
  return Object.assign(new EventEmitter(), { id })
}

function lifecycle() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the cleanup the lifecycle calls
  return new DesktopRuntimeSenderLifecycle({ cleanupSubscriptionsForConnection: vi.fn() } as never)
}

describe('DesktopRuntimeSenderLifecycle requests', () => {
  it.each(['did-navigate', 'render-process-gone', 'destroyed'])(
    'aborts a held request when the document goes (%s)',
    (event) => {
      const senders = lifecycle()
      const window = sender(1)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lifecycle reads id and subscribes to events
      const held = senders.requestSignalFor(window as never)
      window.emit(event)
      expect(held.signal.aborted).toBe(true)
    }
  )

  it('leaves a request of the next document, another window’s, and an answered one alone', () => {
    const senders = lifecycle()
    const window = sender(1)
    const other = sender(2)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lifecycle reads id and subscribes to events
    const asNever = (contents: EventEmitter): never => contents as never
    const answered = senders.requestSignalFor(asNever(window))
    answered.done()
    const elsewhere = senders.requestSignalFor(asNever(other))
    window.emit('did-navigate')
    const next = senders.requestSignalFor(asNever(window))
    expect(answered.signal.aborted).toBe(false)
    expect(elsewhere.signal.aborted).toBe(false)
    expect(next.signal.aborted).toBe(false)
    window.emit('render-process-gone')
    expect(next.signal.aborted).toBe(true)
    expect(elsewhere.signal.aborted).toBe(false)
  })
})
