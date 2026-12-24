import { Window } from 'happy-dom'
import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import type { BrowserActionEffects } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import {
  applyActionAuthEffects,
  detectBrowserAuthNotice,
  toBrowserAuthNoticeProfile,
  type BrowserAuthNoticeProfile
} from './browser-auth-notice'

vi.mock('../../routing/input-ownership/remote-cli-page-admission', () => ({
  readRemoteCliAdmittedPage: (_id: number, read: () => Promise<unknown>) => read()
}))

const PROFILE: BrowserAuthNoticeProfile = {
  profileId: 'default',
  profileLabel: 'Default',
  importedFrom: 'Chrome'
}

function htmlGuest(url: string, html: string) {
  let currentUrl = url
  const executeJavaScriptInIsolatedWorld = vi.fn(
    async (_worldId: number, sources: { code: string }[]) => {
      const win = new Window({ url: currentUrl })
      try {
        win.document.write(html)
        // happy-dom reports zero bounding boxes without a layout engine; mark elements non-hidden unless styled hidden.
        for (const el of win.document.querySelectorAll('*')) {
          Object.defineProperty(el, 'getBoundingClientRect', {
            value: () => ({ width: 100, height: 24 })
          })
        }
        return win.eval(sources[0].code)
      } finally {
        await win.happyDOM.close()
      }
    }
  )
  const guest = {
    id: 42,
    getURL: () => currentUrl,
    setURL: (next: string) => {
      currentUrl = next
    },
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    executeJavaScriptInIsolatedWorld
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: detectBrowserAuthNotice reads only the WebContents members faked above.
    guest: guest as unknown as WebContents,
    setURL: guest.setURL,
    executeJavaScriptInIsolatedWorld
  }
}

describe('detectBrowserAuthNotice', () => {
  it('runs zero DOM probes on normal HTTP 200 pages, non-sign-in paths, 401/403, and explicit sign-in URLs', async () => {
    const cases: [string, number, string | undefined][] = [
      ['https://github.com/stablyai/orca/pull/123', 200, undefined],
      ['https://example.com/docs/login', 200, undefined],
      ['https://example.com/oauth/authorize', 200, undefined],
      ['https://example.com/logout', 200, undefined],
      ['http://127.0.0.1:8080/dashboard', 200, undefined],
      ['https://app.example.com/private', 401, 'http-auth-error'],
      ['https://app.example.com/private', 403, 'http-auth-error'],
      ['https://github.com/login?return_to=%2Forg%2Frepo', 200, 'sign-in-page'],
      ['http://127.0.0.1:4567/login', 200, 'sign-in-page']
    ]
    for (const [url, httpStatus, expectedKind] of cases) {
      const { guest, executeJavaScriptInIsolatedWorld } = htmlGuest(url, '<h1>Page</h1>')
      const notice = await detectBrowserAuthNotice({ guest, url, httpStatus, profile: PROFILE })
      expect(notice?.kind).toBe(expectedKind)
      expect(executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    }
  })

  it('probes 404 HTML accurately: catches sign-in links/forms and rejects newsletter inputs, docs links, and hidden links', async () => {
    const url = 'https://github.com/org/private-repo/pull/42'
    const cases: [string, boolean][] = [
      ['<a href="/login?return_to=%2Fprivate">Sign in</a><h1>404</h1>', true],
      ['<form action="/sessions/new"><button>Continue</button></form>', true],
      ['<input type="password" name="pw">', true],
      ['<button>Log in with SSO</button>', true],
      ['<h1>404 Not Found</h1><a href="/">Go Home</a>', false],
      [
        '<h1>404</h1><form><input type="email" name="email" placeholder="Newsletter"></form>',
        false
      ],
      ['<h1>404</h1><a href="/docs/login">Sign in</a>', false],
      ['<h1>404</h1><a href="/login" style="display:none">Sign in</a>', false]
    ]
    for (const [html, expected] of cases) {
      const { guest } = htmlGuest(url, html)
      const notice = await detectBrowserAuthNotice({
        guest,
        url,
        httpStatus: 404,
        profile: PROFILE
      })
      expect(Boolean(notice), html).toBe(expected)
      if (expected) {
        expect(notice).toEqual({
          kind: 'not-found-sign-in-prompt',
          httpStatus: 404,
          profileId: 'default',
          profileLabel: 'Default',
          importedFrom: 'Chrome'
        })
      }
    }
  })

  it('does not re-report stale 404 status or misclassify a 500 /login page on fragment changes', async () => {
    for (const [url, httpStatus] of [
      ['https://example.com/missing#section', 404],
      ['https://example.com/login#top', 500]
    ] as const) {
      const { guest, executeJavaScriptInIsolatedWorld } = htmlGuest(
        url,
        '<a href="/login">Sign in</a>'
      )
      const effects: BrowserActionEffects = { settled: true }
      await applyActionAuthEffects({
        effects,
        guest,
        url,
        httpStatus,
        crossDocumentNavigated: false,
        urlChanged: true,
        skipDomProbe: false,
        profile: PROFILE
      })
      expect(effects.httpStatus).toBeUndefined()
      expect(effects.authNotice).toBeUndefined()
      expect(executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    }
  })

  it('omits importedFrom for non-imported or manual profiles', () => {
    expect(toBrowserAuthNoticeProfile({ id: 'iso-1', label: 'Work', source: null })).toEqual({
      profileId: 'iso-1',
      profileLabel: 'Work'
    })
    expect(
      toBrowserAuthNoticeProfile({
        id: 'default',
        label: 'Default',
        source: { browserFamily: 'manual', importedAt: 1 }
      })
    ).toEqual({ profileId: 'default', profileLabel: 'Default' })
  })

  it('maps dia profiles to importedFrom Dia', () => {
    expect(
      toBrowserAuthNoticeProfile({
        id: 'dia-1',
        label: 'Dia',
        source: { browserFamily: 'dia', importedAt: 1 }
      })
    ).toEqual({
      profileId: 'dia-1',
      profileLabel: 'Dia',
      importedFrom: 'Dia'
    })
  })
})
