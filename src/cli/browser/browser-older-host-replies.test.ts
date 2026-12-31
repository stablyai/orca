import { describe, expect, it } from 'vitest'
import {
  readConsoleEntries,
  readDragEnds,
  readInterceptedRequests,
  readNetworkEntries
} from './browser-older-host-replies'

const CLEAR = '\u001b[2J'
const CLIPBOARD = '\u001b]52;c;aGk=\u0007'
const TOKEN_URL = 'https://kagi.com/search?token=secret&q=cats'

describe('text of replies from older hosts', () => {
  it('drops terminal controls a page put in its console messages', () => {
    const messages = [
      { type: `log${CLEAR}\n`, text: `safe\rfake${CLIPBOARD}\nline 2\u009b31m\u0008\ttab` }
    ]
    expect(readConsoleEntries({ messages }, undefined)).toEqual([
      { level: 'log ', text: 'safe\nfake\nline 2\ttab' }
    ])
  })

  it('drops the Kagi token from every URL in a console message', () => {
    const text = `went to (${TOKEN_URL}&a=it's), {"url":"https://kagi.com/search?q=dogs&token=secret"}.`
    expect(readConsoleEntries({ messages: [{ type: 'log', text }] }, undefined)).toEqual([
      {
        level: 'log',
        text: `went to (https://kagi.com/search?q=cats&a=it's), {"url":"https://kagi.com/search?q=dogs"}.`
      }
    ])
  })

  it('drops terminal controls and the Kagi token from network requests', () => {
    const requests = [
      {
        url: TOKEN_URL,
        method: `GET${CLEAR}`,
        status: 200,
        mimeType: `text/html${CLIPBOARD}\r\nx`
      },
      // Controls inside the host must not hide the token.
      { url: `https://ka${CLEAR}gi\n.com/search?q=cats&token=secret`, method: 'GET' },
      { url: 'https://example.com/?token=kept', method: 'GET' },
      // Hosts are not validated: a status can be text.
      { url: 'https://example.com/', method: 'GET', status: JSON.parse('"200\\r500"') }
    ]
    expect(readNetworkEntries({ requests }, undefined)).toEqual([
      {
        url: 'https://kagi.com/search?q=cats',
        method: 'GET',
        status: 200,
        mimeType: 'text/html x'
      },
      { url: 'https://kagi.com/search?q=cats', method: 'GET' },
      { url: 'https://example.com/?token=kept', method: 'GET' },
      { url: 'https://example.com/', method: 'GET' }
    ])
  })

  it('drops them from intercepted requests and drag ends', () => {
    const request = {
      requestId: `7${CLEAR}`,
      url: TOKEN_URL,
      method: `POST${CLIPBOARD}`,
      headers: {},
      resourceType: 'Fetch\nDocument'
    }
    expect(readInterceptedRequests({ requests: [request] })).toMatchObject([
      {
        id: '7',
        url: 'https://kagi.com/search?q=cats',
        method: 'POST',
        resourceType: 'Fetch Document'
      }
    ])
    expect(
      readDragEnds({ dragged: true, source: `#a${CLEAR}`, target: `#b\r${CLIPBOARD}` })
    ).toEqual({ from: '#a', to: '#b ' })
  })
})
