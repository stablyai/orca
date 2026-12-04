/**
 * Which inputs of this document Orca filled for an agent login. A document lives on in Chromium's
 * back/forward cache when the tab navigates away, and going back shows the same document again,
 * with its fields and the page's own memory. Main asks this module, each time the tab shows a
 * document again, whether that document was filled, and keeps the agent's page tools blocked if so.
 * As a second layer, the fields Orca filled are emptied when the document goes into that cache.
 */
import { PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS } from './browser-password-guest-channels'
import type { BrowserPasswordGuestPort } from './browser-password-guest-port'

export type BrowserPasswordAgentDocument = {
  /** Call for every input an agent login fill wrote, with the value it wrote. */
  noteWritten: (input: HTMLInputElement, value: string) => void
  /** Answers main's `agentDocument` query. */
  answer: (payload: unknown) => void
}

function clearValue(input: HTMLInputElement): void {
  const nativeValueSetter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value'
  )?.set
  if (nativeValueSetter) {
    nativeValueSetter.call(input, '')
  } else {
    input.value = ''
  }
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

export function createBrowserPasswordAgentDocument(
  port: BrowserPasswordGuestPort,
  win: Window = window
): BrowserPasswordAgentDocument {
  const written = new Map<HTMLInputElement, string>()
  // Stays true once set: the page may have copied the value into its own memory, which clearing
  // the fields cannot reach.
  let vaultFilled = false

  win.addEventListener('pagehide', (event) => {
    if (!('persisted' in event) || event.persisted !== true) {
      return
    }
    // Only fields that still hold what Orca wrote: anything else the person or page typed since.
    for (const [input, value] of written) {
      if (input.isConnected && input.value === value) {
        clearValue(input)
      }
    }
    written.clear()
  })

  return {
    noteWritten: (input, value) => {
      vaultFilled = true
      written.set(input, value)
    },
    answer: (payload) => {
      const requestId =
        typeof payload === 'object' && payload !== null && 'requestId' in payload
          ? payload.requestId
          : null
      if (typeof requestId === 'string') {
        port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.agentDocumentResult, {
          requestId,
          vaultFilled
        })
      }
    }
  }
}
