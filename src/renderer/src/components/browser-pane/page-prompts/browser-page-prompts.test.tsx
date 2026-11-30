// @vitest-environment happy-dom
import { render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserLocalPagePrompt } from '../../../../../shared/browser/prompts/browser-page-prompt'
import type { ConfirmationDialogOptions } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import {
  registerBrowserGuestActivity,
  setBrowserGuestVisible,
  unregisterBrowserGuestActivity
} from '../host-guest/browser-guest-activity'
import { BrowserPagePrompts } from './browser-page-prompts'

function confirmFrom(browserPageId: string): BrowserLocalPagePrompt<'javascript-dialog'> {
  return {
    requestId: `request-${browserPageId}`,
    browserPageId,
    kind: 'javascript-dialog',
    details: { type: 'confirm', message: browserPageId, defaultPromptText: '', origin: null }
  }
}

function showPage(browserPageId: string, visible: boolean): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the id is read.
  registerBrowserGuestActivity(browserPageId, { getWebContentsId: () => 1 } as Electron.WebviewTag)
  setBrowserGuestVisible(browserPageId, visible)
}

afterEach(() => {
  unregisterBrowserGuestActivity('hidden')
  unregisterBrowserGuestActivity('shown')
})

describe('BrowserPagePrompts', () => {
  it('asks a hidden page’s dialog only once that page is shown', async () => {
    let sendRequest: (request: BrowserLocalPagePrompt) => void = () => {}
    const respondPagePrompt = vi.fn(async () => 'answered' as const)
    const confirm = vi.fn(async (_options: ConfirmationDialogOptions) => true)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        browser: {
          onPagePromptRequest: (callback: typeof sendRequest) => {
            sendRequest = callback
            return () => {}
          },
          onPagePromptClosed: () => () => {},
          respondPagePrompt
        }
      }
    })
    showPage('hidden', false)
    showPage('shown', true)
    render(
      <ConfirmationDialogContext.Provider value={confirm}>
        <BrowserPagePrompts />
      </ConfirmationDialogContext.Provider>
    )

    // The hidden page asks first, so it would be asked by the time the shown page is.
    sendRequest(confirmFrom('hidden'))
    sendRequest(confirmFrom('shown'))
    // The first ask lazy-loads every prompt handler.
    await waitFor(() => expect(respondPagePrompt).toHaveBeenCalledTimes(1), { timeout: 5000 })
    expect(confirm.mock.calls.map(([options]) => options.description)).toEqual(['shown'])

    setBrowserGuestVisible('hidden', true)
    await waitFor(() => expect(respondPagePrompt).toHaveBeenCalledTimes(2))
    expect(respondPagePrompt).toHaveBeenLastCalledWith({
      requestId: 'request-hidden',
      answer: { accept: true, promptText: '' }
    })
  })
})
