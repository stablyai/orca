import { describe, expect, it } from 'vitest'
import {
  INITIAL_OSC52_CLIPBOARD_NOTE_STATE,
  osc52RetryClicked,
  osc52RetrySettled,
  osc52WriteDispatched,
  osc52WriteFailed,
  osc52WriteSucceeded,
  type Osc52ClipboardNoteState
} from './osc52-clipboard-note-state'

const desktop = { isWeb: false }
const web = { isWeb: true }

function fail(
  state: Osc52ClipboardNoteState,
  text: string,
  options: {
    userInitiated: boolean
    isWeb: boolean
    writeSeq?: number
    reason?: 'busy' | 'unconfirmed'
  }
) {
  const dispatched = osc52WriteDispatched(state, options.userInitiated)
  return osc52WriteFailed(dispatched.state, {
    ticket: dispatched.ticket,
    text,
    reason: options.reason ?? 'busy',
    userInitiated: options.userInitiated,
    isWeb: options.isWeb,
    writeSeq: options.writeSeq ?? 0
  })
}

describe('OSC 52 clipboard note state', () => {
  it('stays quiet on desktop when nobody just acted, and keeps an earlier note valid', () => {
    const shown = fail(INITIAL_OSC52_CLIPBOARD_NOTE_STATE, 'mine', {
      userInitiated: true,
      ...desktop
    })
    const background = fail(shown.state, 'agent', { userInitiated: false, ...desktop })
    expect(background.show).toBeNull()
    expect(osc52RetryClicked(background.state, shown.show!.serial, 0).decision).toBe('write')
  })

  it('never lets a background refusal replace a note the user caused, even on web', () => {
    const shown = fail(INITIAL_OSC52_CLIPBOARD_NOTE_STATE, 'mine', { userInitiated: true, ...web })
    const background = fail(shown.state, 'agent', { userInitiated: false, ...web })
    expect(background.show).toBeNull()
    expect(background.state.displayed?.text).toBe('mine')
  })

  it('a dispatch alone dismisses nothing; only a newer landed write retires the note', () => {
    const shown = fail(INITIAL_OSC52_CLIPBOARD_NOTE_STATE, 'mine', {
      userInitiated: true,
      ...desktop
    })
    const background = osc52WriteDispatched(shown.state, false)
    expect(background.state.displayed?.text).toBe('mine')
    const landed = osc52WriteSucceeded(background.state, background.ticket, 1)
    expect(landed.dismissSerial).toBe(shown.show!.serial)
  })

  it('a newer user copy disables the old retry without dismissing it', () => {
    const shown = fail(INITIAL_OSC52_CLIPBOARD_NOTE_STATE, 'old', {
      userInitiated: true,
      ...desktop
    })
    const newer = osc52WriteDispatched(shown.state, true)
    expect(newer.state.displayed?.text).toBe('old')
    expect(osc52RetryClicked(newer.state, shown.show!.serial, 0).decision).toBe('close')
  })

  it('a retry after an explicit copy landed writes nothing (write sequence moved)', () => {
    const shown = fail(INITIAL_OSC52_CLIPBOARD_NOTE_STATE, 'old', {
      userInitiated: true,
      ...desktop
    })
    expect(osc52RetryClicked(shown.state, shown.show!.serial, 1).decision).toBe('close')
  })

  it('a double click writes once and leaves the screen alone the second time', () => {
    const shown = fail(INITIAL_OSC52_CLIPBOARD_NOTE_STATE, 'mine', {
      userInitiated: true,
      ...desktop
    })
    const first = osc52RetryClicked(shown.state, shown.show!.serial, 0)
    const second = osc52RetryClicked(first.state, shown.show!.serial, 0)
    expect([first.decision, second.decision]).toEqual(['write', 'ignore'])
  })

  it('shows C only for the current retry, and not after a newer note or a newer landed copy', () => {
    const shown = fail(INITIAL_OSC52_CLIPBOARD_NOTE_STATE, 'mine', {
      userInitiated: true,
      ...desktop
    })
    const serial = shown.show!.serial
    const clicked = osc52RetryClicked(shown.state, serial, 0).state

    expect(osc52RetrySettled(clicked, serial, { ok: false, writeSeq: 0 }).show?.kind).toBe(
      'retryFailed'
    )
    expect(osc52RetrySettled(clicked, serial, { ok: true, writeSeq: 1 }).show).toBeNull()
    expect(osc52RetrySettled(clicked, serial, { ok: false, writeSeq: 1 }).show).toBeNull()

    const newerNote = fail(clicked, 'newer', { userInitiated: true, ...desktop })
    expect(osc52RetrySettled(newerNote.state, serial, { ok: false, writeSeq: 0 }).show).toBeNull()
    expect(newerNote.state.displayed?.text).toBe('newer')
  })

  it('uses B′ only for an unconfirmed Windows read-back', () => {
    const unconfirmed = fail(INITIAL_OSC52_CLIPBOARD_NOTE_STATE, 'x', {
      userInitiated: true,
      reason: 'unconfirmed',
      ...desktop
    })
    const busy = fail(INITIAL_OSC52_CLIPBOARD_NOTE_STATE, 'x', { userInitiated: true, ...desktop })
    expect([unconfirmed.show?.kind, busy.show?.kind]).toEqual(['unconfirmed', 'failed'])
  })
})
