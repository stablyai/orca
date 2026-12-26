import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { translateResult } from './agent-browser-bridge-result'
import { UnreadableAgentBrowserReply } from './agent-browser-batch-command'
import {
  rememberBrowserPasswordAgentFilledValue,
  resetBrowserPasswordAgentFilledValuesForTests
} from '../../../browser-passwords/browser-password-agent-filled-values'

// Made up for these tests only.
const FILLED = 'e2e-Vt9kq-lantern-4417-zz'

function envelope(reply: unknown): string {
  return JSON.stringify(reply)
}

describe('translateResult scrubs a password Orca filled', () => {
  // Files sharing a worker can leave a fill behind, and the first test needs none.
  beforeEach(() => resetBrowserPasswordAgentFilledValuesForTests())
  afterEach(() => resetBrowserPasswordAgentFilledValuesForTests())

  it('passes replies through untouched while no tab has a fill', () => {
    const stdout = envelope({ success: true, data: { snapshot: `textbox "Note": ${FILLED}` } })
    expect(translateResult(stdout)).toEqual({
      ok: true,
      result: { snapshot: `textbox "Note": ${FILLED}` }
    })
  })

  it('replaces it in a click reply, its change list and a snapshot', () => {
    rememberBrowserPasswordAgentFilledValue(FILLED)
    const stdout = envelope({
      success: true,
      data: {
        clicked: 'e5',
        effects: [
          { delta: `+ textbox "Password" [ref=e4]: ${FILLED}\n+ StaticText "${FILLED}"` },
          { title: `Hi ${encodeURIComponent(FILLED)}` }
        ],
        snapshot: `- textbox "Password" [ref=e4]: ${FILLED}`
      }
    })
    const translated = translateResult(stdout)
    expect(JSON.stringify(translated)).not.toContain('lantern')
    expect(translated).toEqual({
      ok: true,
      result: {
        clicked: 'e5',
        effects: [
          { delta: '+ textbox "Password" [ref=e4]: [redacted]\n+ StaticText "[redacted]"' },
          { title: 'Hi [redacted]' }
        ],
        snapshot: '- textbox "Password" [ref=e4]: [redacted]'
      }
    })
  })

  it('replaces it in an error and in output it cannot parse', () => {
    rememberBrowserPasswordAgentFilledValue(FILLED)
    const failed = translateResult(envelope({ success: false, error: `No element "${FILLED}"` }))
    expect(failed).toEqual({
      ok: false,
      error: expect.objectContaining({ message: 'No element "[redacted]"' })
    })
    const garbled = (): unknown => translateResult(`not json ${FILLED}`)
    expect(garbled).toThrow(UnreadableAgentBrowserReply)
    expect(garbled).toThrow(/^Unexpected output from agent-browser: not json \[redacted\]$/)
  })
})
