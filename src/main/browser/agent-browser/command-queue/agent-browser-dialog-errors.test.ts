import { afterEach, describe, expect, it, vi } from 'vitest'
import { quoteDialogMessage } from './agent-browser-dialog-errors'
import {
  rememberBrowserPasswordAgentFilledValue,
  resetBrowserPasswordAgentFilledValuesForTests
} from '../../../browser-passwords/browser-password-agent-filled-values'

vi.mock('../../guest-lifecycle/prompts/browser-javascript-dialogs', () => ({
  getBrowserJavaScriptDialog: () => null
}))

// Made up for this test only.
const PASSWORD = 'e2e-Rv7qx-zqpyr-5531-kite'

describe('quoteDialogMessage', () => {
  afterEach(() => resetBrowserPasswordAgentFilledValuesForTests())

  it('scrubs a filled password before the 500-character cut', () => {
    rememberBrowserPasswordAgentFilledValue(PASSWORD)
    // The value straddles the cut, so a scrub after it would miss the part left.
    const message = `${'m'.repeat(490)}${PASSWORD}`
    const quoted = quoteDialogMessage({ type: 'alert', message, defaultPromptText: '' })
    expect(quoted).not.toMatch(/Rv7qx|zqpyr|5531/)
    expect(quoted).toBe(JSON.stringify(`${'m'.repeat(490)}[redacted]`))
  })

  it('still cuts long page text when nothing was filled', () => {
    const quoted = quoteDialogMessage({
      type: 'alert',
      message: 'x'.repeat(600),
      defaultPromptText: ''
    })
    expect(quoted).toBe(JSON.stringify(`${'x'.repeat(500)}…`))
  })
})
