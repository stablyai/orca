import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { navigateWebContentsHistory } from './agent-browser-history-navigation'

function createHistoryWebContents(opts: { url: string; title: string; onGoBack?: () => void }): {
  wc: WebContents
  emitter: EventEmitter
  setPage: (url: string, title: string) => void
} {
  let currentUrl = opts.url
  let currentTitle = opts.title
  const emitter = new EventEmitter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigateWebContentsHistory reads only EventEmitter, navigationHistory, isDestroyed, getURL, getTitle.
  const wc = Object.assign(emitter, {
    navigationHistory: {
      canGoBack: () => true,
      canGoForward: () => true,
      goBack: () => opts.onGoBack?.(),
      goForward: () => {}
    },
    isDestroyed: () => false,
    getURL: () => currentUrl,
    getTitle: () => currentTitle
  }) as unknown as WebContents
  return {
    wc,
    emitter,
    setPage: (url, title) => {
      currentUrl = url
      currentTitle = title
    }
  }
}

describe('navigateWebContentsHistory', () => {
  it('ignores outgoing cancelled load events and subframe in-page noise until the traversal finishes', async () => {
    const fake = createHistoryWebContents({
      url: 'https://example.com/outgoing',
      title: 'Outgoing Page',
      onGoBack: () => {
        queueMicrotask(() => {
          fake.emitter.emit(
            'did-fail-load',
            {},
            -3,
            'ERR_ABORTED',
            'https://example.com/outgoing',
            true
          )
          fake.emitter.emit('did-finish-load')
          fake.emitter.emit('did-stop-loading')
          fake.emitter.emit('did-navigate-in-page', {}, 'https://example.com/frame?t=1', false)

          queueMicrotask(() => {
            fake.setPage('https://example.com/previous', 'Previous Page')
            fake.emitter.emit(
              'did-frame-navigate',
              {},
              'https://example.com/previous',
              200,
              'OK',
              true,
              1,
              1
            )
            fake.emitter.emit('did-stop-loading')
          })
        })
      }
    })

    const result = await navigateWebContentsHistory(fake.wc, 'back')
    expect(result).toEqual({
      url: 'https://example.com/previous',
      title: 'Previous Page'
    })
  })
})
