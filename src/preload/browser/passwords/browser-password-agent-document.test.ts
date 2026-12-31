// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createBrowserPasswordAgentDocument } from './browser-password-agent-document'
import { installBrowserPasswordDetector } from './browser-password-detector'
import {
  PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS,
  PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS
} from './browser-password-guest-channels'
import type { BrowserPasswordGuestPort } from './browser-password-guest-port'

// Made up for this test.
const WRITTEN = 'test-only-value-1234'

function fakePort() {
  const sent: { channel: string; payload: unknown }[] = []
  const listeners = new Map<string, (payload: unknown) => void>()
  const port: BrowserPasswordGuestPort = {
    send: (channel, payload) => sent.push({ channel, payload }),
    on: (channel, listener) => listeners.set(channel, listener)
  }
  return { port, sent, listeners }
}

// Why not `new PageTransitionEvent`: happy-dom has none, so build the same shape Chromium sends.
function pageHide(persisted: boolean): void {
  const event = new Event('pagehide')
  Object.defineProperty(event, 'persisted', { value: persisted })
  window.dispatchEvent(event)
}

function passwordInput(): HTMLInputElement {
  document.body.innerHTML = '<form><input type="password"></form>'
  const input = document.querySelector('input')
  if (!input) {
    throw new Error('no input')
  }
  return input
}

describe('browser password agent document', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('answers whether Orca filled this document, and keeps saying so', () => {
    const { port, sent } = fakePort()
    const doc = createBrowserPasswordAgentDocument(port)
    doc.answer({ requestId: 'r1' })
    const input = passwordInput()
    input.value = WRITTEN
    doc.noteWritten(input, WRITTEN)
    doc.answer({ requestId: 'r2' })
    // The page may hold a copy, so emptying the field does not make the document clean.
    pageHide(true)
    doc.answer({ requestId: 'r3' })
    doc.answer({ nope: true })
    expect(sent).toEqual([
      {
        channel: PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.agentDocumentResult,
        payload: { requestId: 'r1', vaultFilled: false }
      },
      {
        channel: PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.agentDocumentResult,
        payload: { requestId: 'r2', vaultFilled: true }
      },
      {
        channel: PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.agentDocumentResult,
        payload: { requestId: 'r3', vaultFilled: true }
      }
    ])
  })

  it('empties the fields Orca filled when the page goes into the back/forward cache', () => {
    const doc = createBrowserPasswordAgentDocument(fakePort().port)
    const input = passwordInput()
    input.value = WRITTEN
    doc.noteWritten(input, WRITTEN)
    const events: string[] = []
    input.addEventListener('input', () => events.push('input'))
    input.addEventListener('change', () => events.push('change'))
    pageHide(true)
    expect(input.value).toBe('')
    // Pages that mirror the field in their own state hear about it.
    expect(events).toEqual(['input', 'change'])
  })

  it('leaves fields alone on an ordinary unload, or once someone changed them', () => {
    const doc = createBrowserPasswordAgentDocument(fakePort().port)
    const input = passwordInput()
    input.value = WRITTEN
    doc.noteWritten(input, WRITTEN)
    pageHide(false)
    expect(input.value).toBe(WRITTEN)
    input.value = 'typed-by-the-person'
    pageHide(true)
    expect(input.value).toBe('typed-by-the-person')
  })

  it('the detector answers the query before main enables the document', () => {
    const { port, sent, listeners } = fakePort()
    installBrowserPasswordDetector(port)
    listeners.get(PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS.agentDocument)?.({
      requestId: 'r4'
    })
    expect(sent).toEqual([
      {
        channel: PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.agentDocumentResult,
        payload: { requestId: 'r4', vaultFilled: false }
      }
    ])
  })
})
