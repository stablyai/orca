import { afterEach, describe, expect, it } from 'vitest'
import { BrowserError } from '../../../browser/browser-error'
import {
  rememberBrowserPasswordAgentFilledValue,
  resetBrowserPasswordAgentFilledValuesForTests
} from '../../../browser-passwords/browser-password-agent-filled-values'
import { mapDispatcherError } from './dispatcher-error-response'
import { scrubBrowserPasswordRpcResponse } from './browser-password-reply-response'
import { errorResponse, successResponse } from './rpc-response'

// Made up for these tests only.
const FILLED = 'e2e-Vt9kq-lantern-4417-zz'
const meta = { runtimeId: 'runtime-1' }

describe('browser.* RPC replies leave without a filled password', () => {
  afterEach(() => resetBrowserPasswordAgentFilledValuesForTests())

  it('scrubs a browser success that skipped agent-browser (tab titles, clipboard)', () => {
    rememberBrowserPasswordAgentFilledValue(3, FILLED)
    const tabs = successResponse('1', meta, {
      tabs: [
        { title: `Welcome ${FILLED}`, url: `https://site.test/?p=${encodeURIComponent(FILLED)}` }
      ]
    })
    expect(scrubBrowserPasswordRpcResponse('browser.tabList', tabs)).toEqual(
      successResponse('1', meta, {
        tabs: [{ title: 'Welcome [redacted]', url: 'https://site.test/?p=[redacted]' }]
      })
    )
    // Only browser methods: anything else is the caller's own data.
    const other = successResponse('2', meta, { text: FILLED })
    expect(scrubBrowserPasswordRpcResponse('files.read', other)).toBe(other)
  })

  it('leaves the envelope alone: id, runtime id and error code are not the reply', () => {
    // Made up: a short value that is also part of the request id, the runtime id and the code.
    const value = 'request-7f3a'
    rememberBrowserPasswordAgentFilledValue(3, value)
    const envelope = { runtimeId: `runtime-${value}` }
    const success = successResponse(`${value}-1`, envelope, { title: `Hello ${value}` })
    expect(scrubBrowserPasswordRpcResponse('browser.tabList', success)).toEqual(
      successResponse(`${value}-1`, envelope, { title: 'Hello [redacted]' })
    )
    const failure = errorResponse(`${value}-2`, envelope, `${value}_error`, `Saw ${value}`, {
      text: value
    })
    expect(scrubBrowserPasswordRpcResponse('browser.click', failure)).toEqual(
      errorResponse(`${value}-2`, envelope, `${value}_error`, 'Saw [redacted]', {
        text: '[redacted]'
      })
    )
    // Nothing in what the command answered: the same response, not a copy.
    const clean = successResponse(`${value}-3`, envelope, { title: 'Welcome' })
    expect(scrubBrowserPasswordRpcResponse('browser.tabList', clean)).toBe(clean)
  })

  it('scrubs a browser error message and its data', () => {
    rememberBrowserPasswordAgentFilledValue(3, FILLED)
    const error = new BrowserError('browser_error', `Dialog said ${FILLED}`, { text: FILLED })
    const response = mapDispatcherError(
      { id: '3', authToken: 't', method: 'browser.click' },
      meta,
      error
    )
    expect(JSON.stringify(response)).not.toContain('lantern')
    expect(response).toMatchObject({
      ok: false,
      error: { code: 'browser_error', message: 'Dialog said [redacted]' }
    })
    const plain = mapDispatcherError(
      { id: '4', authToken: 't', method: 'browser.goto' },
      meta,
      new Error(`net::ERR at ${FILLED}`)
    )
    expect(JSON.stringify(plain)).not.toContain('lantern')
  })
})
