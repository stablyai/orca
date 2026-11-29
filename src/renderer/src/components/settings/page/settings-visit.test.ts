import { describe, expect, it } from 'vitest'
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
})
