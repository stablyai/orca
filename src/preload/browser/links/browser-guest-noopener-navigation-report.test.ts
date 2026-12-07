// @vitest-environment happy-dom
import type { Window as HappyDOMWindow } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { BrowserGuestNoOpenerNavigation } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import { installBrowserGuestNoOpenerNavigationReport } from './browser-guest-noopener-navigation-report'

describe('installBrowserGuestNoOpenerNavigationReport', () => {
  it('handles preventDefault, trusted submits, form* overrides, and sandboxed iframes', async () => {
    const { happyDOM }: Window & { happyDOM?: HappyDOMWindow['happyDOM'] } = window
    if (happyDOM) {
      happyDOM.settings.navigation.disableChildPageNavigation = true
      happyDOM.settings.navigation.disableFallbackToSetURL = true
      happyDOM.settings.disableIframePageLoading = false
      happyDOM.settings.enableIframePageLoading = true
    }
    const out: (BrowserGuestNoOpenerNavigation | null)[] = []
    installBrowserGuestNoOpenerNavigationReport((r) => out.push(r))
    const a = Object.assign(document.createElement('a'), {
      href: 'https://auth.example.com/login',
      target: '_blank'
    })
    document.body.appendChild(a)
    const click = () =>
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const win = () => window.addEventListener('click', (e) => e.preventDefault(), { once: true })
    const doc = () => document.addEventListener('click', win, { once: true })
    const root = () => document.documentElement.addEventListener('click', doc, { once: true })
    ;[win, doc].forEach((fn) => (a.addEventListener('click', fn, { once: true }), click()))
    expect(out).toEqual([])
    a.addEventListener('click', root, { once: true })
    click()
    await Promise.resolve()
    expect(out.splice(0).at(-1)).toBeNull()
    Object.assign(a, { target: 'help', rel: 'noopener noreferrer' })
    click()
    expect(out.splice(0)).toEqual([
      { kind: 'link', url: a.href, target: 'help', suppressReferrer: true }
    ])
    const sub = (m: string, attrs = '', trusted = true) => {
      document.body.innerHTML = `<form action="https://example.com/s" target="_blank" method="${m}"><button ${attrs}></button></form>`
      const f = document.body.querySelector('form')!
      const ev = new Event('submit', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'submitter', { value: f.firstElementChild })
      if (trusted) {
        Object.defineProperty(ev, 'isTrusted', { value: true })
      }
      f.dispatchEvent(ev)
    }
    const skips: [string, string?, boolean?][] = [
      ['get', '', false],
      ['POST'],
      ['dialog'],
      ['get', 'formmethod="POST"'],
      ['get', 'formtarget=""']
    ]
    skips.forEach(([m, x, t]) => sub(m, x, t))
    expect(out).toEqual([])
    sub('post', 'formmethod="" formaction=""')
    expect(out.splice(0)).toEqual([
      { kind: 'form', url: document.URL, target: '_blank', suppressReferrer: false }
    ])
    const f = document.createElement('iframe')
    const setSb = async (v: string) => {
      f.setAttribute('sandbox', v)
      await Promise.resolve()
      return out.splice(0)
    }
    document.body.appendChild(f)
    expect(await setSb('allow-scripts')).toEqual([
      { kind: 'sandbox', restricted: false, safeOpaque: 1 }
    ])
    expect(await setSb('allow-scripts allow-popups')).toEqual([
      { kind: 'sandbox', restricted: true, safeOpaque: 0 }
    ])
    expect(await setSb('allow-scripts')).toEqual([])
  })
})
