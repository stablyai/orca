import { describe, expect, it } from 'vitest'
import { createClipboardWriteSequence } from '../../../../../shared/clipboard/clipboard-write-sequence'
import type { TerminalClipboardWriteFailureReason } from '../../../../../shared/clipboard/terminal-clipboard-write-failure'
import {
  createOsc52ClipboardNotes,
  OSC52_RETRY_CEILING_MS,
  type Osc52ClipboardNote
} from './osc52-clipboard-notes'

type Gate = { promise: Promise<void>; land: () => Promise<void>; fail: () => Promise<void> }

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function gate(): Gate {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return {
    promise,
    land: async () => {
      resolve()
      await settle()
    },
    fail: async () => {
      reject(new Error('refused'))
      await settle()
    }
  }
}

/** Real write sequence and controller; the toast slot is a single piece of state. */
function harness(sequence = createClipboardWriteSequence()) {
  const slot: { note: Osc52ClipboardNote | null } = { note: null }
  const retries: Gate[] = []
  // A fake clock for the retry ceiling: timers fire only when the test elapses time.
  const clock: { now: number; timers: { at: number; run: () => void }[] } = { now: 0, timers: [] }
  const elapse = (ms: number): void => {
    clock.now += ms
    const due = clock.timers.filter((timer) => timer.at <= clock.now)
    clock.timers = clock.timers.filter((timer) => timer.at > clock.now)
    due.forEach((timer) => timer.run())
  }
  const notes = createOsc52ClipboardNotes({
    setTimer: (ms, run) => {
      const timer = { at: clock.now + ms, run }
      clock.timers.push(timer)
      return () => {
        clock.timers = clock.timers.filter((candidate) => candidate !== timer)
      }
    },
    sequence: sequence.snapshot,
    screen: {
      show: (note) => {
        slot.note = note
      },
      dismiss: () => {
        slot.note = null
      }
    },
    writeText: () => {
      const write = gate()
      retries.push(write)
      return sequence.track(() => write.promise)
    }
  })
  const osc = (
    text: string,
    options: {
      userInitiated?: boolean
      isWeb?: boolean
      reason?: TerminalClipboardWriteFailureReason
    } = {}
  ) => {
    const write = gate()
    // As the bridge does: an unconfirmed Windows write may already be on the clipboard.
    const pending = sequence.track(
      () => write.promise,
      undefined,
      () => options.reason === 'unconfirmed'
    )
    const handle = notes.dispatched({
      text,
      userInitiated: options.userInitiated ?? true,
      isWeb: options.isWeb ?? false,
      seq: sequence.snapshot().dispatched
    })
    void pending.then(handle.succeeded, () => handle.failed(options.reason ?? 'busy'))
    return write
  }
  const explicitCopy = () => {
    const write = gate()
    void sequence.track(() => write.promise).catch(() => {})
    return write
  }
  const click = () => notes.retryClicked(slot.note!.serial)
  return { sequence, slot, retries, osc, explicitCopy, click, notes, elapse }
}

describe('OSC 52 clipboard notes: dispatch-order rule', () => {
  it('drops a failure when an explicit copy was dispatched after the request, landed or not', async () => {
    const { slot, osc, explicitCopy } = harness()
    const request = osc('agent text')
    const copy = explicitCopy()
    await request.fail()
    expect(slot.note).toBeNull()
    await copy.land()
    expect(slot.note).toBeNull()
  })

  it('drops a Windows unconfirmed failure after a native copy', async () => {
    const { sequence, slot, osc } = harness()
    const request = osc('agent text', { reason: 'unconfirmed' })
    sequence.advance()
    await request.fail()
    expect(slot.note).toBeNull()
  })

  it('keeps a real failure that sat behind an older write landing later', async () => {
    const { slot, osc, explicitCopy } = harness()
    const older = explicitCopy()
    const request = osc('mine')
    await older.land()
    await request.fail()
    expect(slot.note?.text).toBe('mine')
  })

  it('two pending web writes rejecting in reverse order leave the newer text on screen', async () => {
    const { slot, osc } = harness()
    const first = osc('first', { userInitiated: false, isWeb: true })
    const second = osc('second', { userInitiated: false, isWeb: true })
    await second.fail()
    await first.fail()
    expect(slot.note?.text).toBe('second')
  })

  it('a failed retry stays on screen as C in the same slot, and the toast is kept open', async () => {
    const { slot, retries, osc, click } = harness()
    await osc('mine').fail()
    expect(click()).toEqual({ keepOpen: true })
    expect(slot.note?.text).toBe('mine')
    await retries[0].fail()
    expect(slot.note?.kind).toBe('retryFailed')
  })

  it('a background web refusal during a retry neither replaces the note nor blocks C', async () => {
    const { slot, retries, osc, click } = harness()
    await osc('mine', { isWeb: true }).fail()
    click()
    await osc('agent', { userInitiated: false, isWeb: true }).fail()
    expect(slot.note?.text).toBe('mine')
    await retries[0].fail()
    expect(slot.note?.kind).toBe('retryFailed')
  })

  it('a retry after a newer copy writes nothing and lets the toast close', async () => {
    const { sequence, slot, osc, explicitCopy, click } = harness()
    await osc('old').fail()
    explicitCopy()
    const before = sequence.snapshot().dispatched
    expect(click()).toEqual({ keepOpen: false })
    expect(sequence.snapshot().dispatched).toBe(before)
    expect(slot.note?.text).toBe('old')
  })

  it('a copy landing while the retry runs retires the note instead of showing C', async () => {
    const { slot, retries, osc, explicitCopy, click } = harness()
    await osc('mine').fail()
    click()
    await explicitCopy().land()
    await retries[0].fail()
    expect(slot.note).toBeNull()
  })

  it('a double click starts one retry', async () => {
    const { sequence, osc, click } = harness()
    await osc('mine').fail()
    const before = sequence.snapshot().dispatched
    click()
    expect(click()).toEqual({ keepOpen: true })
    expect(sequence.snapshot().dispatched).toBe(before + 1)
  })

  it('a background write that fails never supersedes the user’s note', async () => {
    const { sequence, slot, osc, click } = harness()
    await osc('mine').fail()
    await osc('agent', { userInitiated: false }).fail()
    expect(slot.note?.text).toBe('mine')
    const before = sequence.snapshot().dispatched
    expect(click()).toEqual({ keepOpen: true })
    expect(sequence.snapshot().dispatched).toBe(before + 1)
  })

  it('a background write that lands retires the note', async () => {
    const { slot, osc } = harness()
    await osc('mine').fail()
    await osc('agent', { userInitiated: false }).land()
    expect(slot.note).toBeNull()
  })

  it('stays quiet on desktop for a copy nobody just made, and uses B′ only for unconfirmed', async () => {
    const quiet = harness()
    await quiet.osc('agent', { userInitiated: false }).fail()
    expect(quiet.slot.note).toBeNull()
    const unconfirmed = harness()
    await unconfirmed.osc('mine', { reason: 'unconfirmed' }).fail()
    expect(unconfirmed.slot.note?.kind).toBe('unconfirmed')
  })

  it('an older write landing while a newer one is pending leaves the note for the newer to decide', async () => {
    const { slot, osc, explicitCopy } = harness()
    const older = osc('older', { userInitiated: false })
    await osc('mine').fail()
    const newer = explicitCopy()
    await older.land()
    expect(slot.note?.text).toBe('mine')
    await newer.fail()
    expect(slot.note?.text).toBe('mine')
  })

  it('keeps a running retry through the toast closing, and still shows C if it fails', async () => {
    const { slot, retries, osc, click, notes } = harness()
    await osc('mine').fail()
    const serial = slot.note!.serial
    click()
    expect(slot.note).toMatchObject({ serial, retrying: true })
    notes.closed(serial, slot.note!.presentation)
    await retries[0].fail()
    expect(slot.note?.kind).toBe('retryFailed')
  })

  it('a retry of a background web note is the user’s, so a later background refusal cannot take it', async () => {
    const { slot, retries, osc, click } = harness()
    await osc('agent', { userInitiated: false, isWeb: true }).fail()
    click()
    await osc('agent again', { userInitiated: false, isWeb: true }).fail()
    expect(slot.note?.text).toBe('agent')
    await retries[0].fail()
    expect(slot.note?.kind).toBe('retryFailed')
  })

  it('a copy that lands in another Orca window makes the app window’s retry stale', async () => {
    const appWindow = createClipboardWriteSequence()
    // Main relays a popout's landed write to the app window, as the preload bridges do.
    const popout = createClipboardWriteSequence({
      onLocalWriteLanded: () => appWindow.advanceFromOtherWindow()
    })
    const { slot, osc, click } = harness(appWindow)
    await osc('mine').fail()
    await popout.track(() => Promise.resolve())
    expect(click()).toEqual({ keepOpen: false })
    expect(slot.note?.text).toBe('mine')
  })

  it('a retry that never answers lets go of the note at the ceiling, and its late outcome is ignored', async () => {
    const { slot, retries, osc, click, notes, elapse } = harness()
    await osc('mine').fail()
    click()
    elapse(OSC52_RETRY_CEILING_MS)
    expect(slot.note).toBeNull()
    expect(notes.current()).toBeNull()
    await retries[0].fail()
    expect(slot.note).toBeNull()
  })

  it('a retry that answers before the ceiling keeps its C past it', async () => {
    const { slot, retries, osc, click, elapse } = harness()
    await osc('mine').fail()
    click()
    await retries[0].fail()
    elapse(OSC52_RETRY_CEILING_MS)
    expect(slot.note?.kind).toBe('retryFailed')
  })

  it('C after the user closed a running retry opens a new toast instead of reviving the closing one', async () => {
    const { slot, retries, osc, click, notes } = harness()
    await osc('mine').fail()
    const first = slot.note!
    click()
    notes.closed(first.serial, first.presentation)
    await retries[0].fail()
    expect(slot.note).toMatchObject({ kind: 'retryFailed', presentation: first.presentation + 1 })
  })

  it('C after a retry that stayed open replaces the note in the same toast', async () => {
    const { slot, retries, osc, click } = harness()
    await osc('mine').fail()
    const first = slot.note!
    click()
    await retries[0].fail()
    expect(slot.note).toMatchObject({ kind: 'retryFailed', presentation: first.presentation })
  })

  it('a newer write that Windows could not confirm still blocks an older retry', async () => {
    const { slot, osc, click } = harness()
    await osc('old').fail()
    await osc('agent', { userInitiated: false, reason: 'unconfirmed' }).fail()
    expect(slot.note?.text).toBe('old')
    expect(click()).toEqual({ keepOpen: false })
  })

  it('a newer note updated into a toast that then closes moves to a fresh toast', async () => {
    const { slot, osc, notes } = harness()
    await osc('first').fail()
    const first = slot.note!
    await osc('second').fail()
    expect(slot.note).toMatchObject({ text: 'second', presentation: first.presentation })
    // The old toast's expiry fires after the update was queued into the same instance.
    notes.closed(first.serial, first.presentation)
    expect(slot.note).toMatchObject({ text: 'second', presentation: first.presentation + 1 })
  })
})
