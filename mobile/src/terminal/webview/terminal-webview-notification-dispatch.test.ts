import { describe, expect, it } from 'vitest'
import { dispatchTerminalWebViewNotification } from './terminal-webview-notification-dispatch'

describe('dispatchTerminalWebViewNotification', () => {
  it('parses terminal-file-tap fallbacks including guessOnly and drops malformed fallback payloads', () => {
    const received: unknown[] = []
    const handlers = {
      reportEngineError: () => {},
      onFileTap: (candidates: unknown, fallback: unknown) => {
        received.push({ candidates, fallback })
      }
    }

    dispatchTerminalWebViewNotification(
      {
        type: 'terminal-file-tap',
        candidates: [{ pathText: '$.ajax', line: null, column: null }],
        fallback: { type: 'tap', guessOnly: true }
      },
      handlers
    )
    dispatchTerminalWebViewNotification(
      {
        type: 'terminal-file-tap',
        candidates: [{ pathText: '$HOME/foo', line: null, column: null }],
        fallback: { type: 'click', bytes: '\x1b[<0;1;4M\x1b[<0;1;4m', guessOnly: true }
      },
      handlers
    )
    dispatchTerminalWebViewNotification(
      {
        type: 'terminal-file-tap',
        candidates: [{ pathText: '~/proj', line: null, column: null }],
        fallback: { type: 'tap' }
      },
      handlers
    )
    dispatchTerminalWebViewNotification(
      {
        type: 'terminal-file-tap',
        candidates: [{ pathText: '$env.PATH', line: null, column: null }],
        fallback: { type: 'click', bytes: '' }
      },
      handlers
    )

    expect(received).toEqual([
      {
        candidates: [{ pathText: '$.ajax', line: null, column: null }],
        fallback: { type: 'tap', guessOnly: true }
      },
      {
        candidates: [{ pathText: '$HOME/foo', line: null, column: null }],
        fallback: { type: 'click', bytes: '\x1b[<0;1;4M\x1b[<0;1;4m', guessOnly: true }
      },
      {
        candidates: [{ pathText: '~/proj', line: null, column: null }],
        fallback: { type: 'tap' }
      },
      {
        candidates: [{ pathText: '$env.PATH', line: null, column: null }],
        fallback: undefined
      }
    ])
  })
})
