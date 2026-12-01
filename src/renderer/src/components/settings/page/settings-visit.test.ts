import { describe, expect, it, vi } from 'vitest'
import { createSettingsVisit } from './settings-visit'

/** A prompt whose answer the test delivers later; it ignores abort, like a dialog answered as it exits. */
function heldPrompt() {
  let deliver: (answer: boolean) => void = () => {}
  let seen: AbortSignal | undefined
  const prompt = (signal: AbortSignal) => {
    seen = signal
    return new Promise<boolean>((resolve) => {
      deliver = resolve
    })
  }
  return { prompt, deliver: (answer: boolean) => deliver(answer), signal: () => seen }
}

describe('createSettingsVisit', () => {
  it('passes a live Discard and a live Cancel through', async () => {
    const visit = createSettingsVisit()
    const discard = heldPrompt()
    const asked = visit.ask(discard.prompt)
    discard.deliver(true)
    expect(await asked).toBe(true)
    const cancel = heldPrompt()
    const asked2 = visit.ask(cancel.prompt)
    cancel.deliver(false)
    expect(await asked2).toBe(false)
  })

  it('ending the visit aborts the open prompt’s signal', () => {
    const visit = createSettingsVisit()
    const held = heldPrompt()
    void visit.ask(held.prompt)
    expect(held.signal()?.aborted).toBe(false)
    visit.end()
    expect(held.signal()?.aborted).toBe(true)
    expect(visit.isCurrent()).toBe(false)
  })

  it('an old Discard that arrives after the visit ended counts as Cancel', async () => {
    const visit = createSettingsVisit()
    const held = heldPrompt()
    const asked = visit.ask(held.prompt)
    visit.end()
    held.deliver(true)
    expect(await asked).toBe(false)
  })

  it('an ended visit never asks again', async () => {
    const visit = createSettingsVisit()
    visit.end()
    let asked = false
    expect(
      await visit.ask(async () => {
        asked = true
        return true
      })
    ).toBe(false)
    expect(asked).toBe(false)
  })

  it('a caller’s own signal still cancels the prompt within a live visit', () => {
    const visit = createSettingsVisit()
    const caller = new AbortController()
    const held = heldPrompt()
    void visit.ask(held.prompt, caller.signal)
    caller.abort()
    expect(held.signal()?.aborted).toBe(true)
    expect(visit.isCurrent()).toBe(true)
  })

  it('repeated Cancel and Discard leave no listener on the visit or the caller signal', async () => {
    const visit = createSettingsVisit()
    const caller = new AbortController()
    const live = new Set<EventListenerOrEventListenerObject>()
    for (const signal of [visit.signal, caller.signal]) {
      const add = signal.addEventListener.bind(signal)
      const remove = signal.removeEventListener.bind(signal)
      vi.spyOn(signal, 'addEventListener').mockImplementation((type, listener, options) => {
        if (listener) {
          live.add(listener)
        }
        add(type, listener, options)
      })
      vi.spyOn(signal, 'removeEventListener').mockImplementation((type, listener, options) => {
        if (listener) {
          live.delete(listener)
        }
        remove(type, listener, options)
      })
    }
    for (let round = 0; round < 20; round += 1) {
      const held = heldPrompt()
      const asked = visit.ask(held.prompt, round % 2 === 0 ? caller.signal : undefined)
      expect(live.size).toBeGreaterThan(0)
      held.deliver(round % 3 !== 0)
      expect(await asked).toBe(round % 3 !== 0)
      expect(live.size).toBe(0)
    }
    // The visit is still live: a prompt open at its end is aborted, and its late Discard counts as Cancel.
    const open = heldPrompt()
    const asked = visit.ask(open.prompt)
    visit.end()
    expect(open.signal()?.aborted).toBe(true)
    open.deliver(true)
    expect(await asked).toBe(false)
    expect(live.size).toBe(0)
  })

  it('an already aborted caller signal never asks', async () => {
    const visit = createSettingsVisit()
    const caller = new AbortController()
    caller.abort()
    let asked = false
    expect(
      await visit.ask(async () => {
        asked = true
        return true
      }, caller.signal)
    ).toBe(false)
    expect(asked).toBe(false)
    expect(visit.isCurrent()).toBe(true)
  })
})
