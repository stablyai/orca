// @vitest-environment happy-dom
import type { Window as HappyDOMWindow } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { BrowserGuestNoOpenerNavigation } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import { installBrowserGuestNoOpenerNavigationReport } from './browser-guest-noopener-navigation-report'

describe('installBrowserGuestNoOpenerNavigationReport', () => {
  it('handles preventDefault, stopPropagation, submits, form* overrides, and sandboxed iframes', async () => {
    const { happyDOM }: Window & { happyDOM?: HappyDOMWindow['happyDOM'] } = window
    const cfg = happyDOM?.settings
    if (cfg) {
      cfg.navigation.disableChildPageNavigation = cfg.navigation.disableFallbackToSetURL = true
      cfg.disableIframePageLoading = false
      cfg.enableIframePageLoading = true
    }
    const out: (BrowserGuestNoOpenerNavigation | null)[] = []
    const take = () => out.splice(0)
    installBrowserGuestNoOpenerNavigationReport((r) => out.push(r))
    const a = document.createElement('a')
    Object.assign(a, { href: 'https://auth.example.com/login', target: '_blank' })
    document.body.appendChild(a)
    const ev = () => new MouseEvent('click', { bubbles: true, cancelable: true })
    const click = () => a.dispatchEvent(ev())
    const win = () => window.addEventListener('click', (e) => e.preventDefault(), { once: true })
    const doc = () => document.addEventListener('click', win, { once: true })
    const root = () => document.documentElement.addEventListener('click', doc, { once: true })
    let seen = -1
    const stopCancel = (e: Event) => (e.stopPropagation(), e.preventDefault(), (seen = out.length))
    for (const fn of [win, doc, root, stopCancel]) {
      a.addEventListener('click', fn, { once: true })
      click()
    }
    expect([seen, out.length]).toEqual([0, 0])
    a.addEventListener('click', (e) => e.stopPropagation(), { once: true })
    click()
    const lnk = (target: string, sr: boolean) => ({
      kind: 'link',
      url: a.href,
      target,
      suppressReferrer: sr
    })
    expect(take()).toEqual([lnk('_blank', false)])
    Object.assign(a, { target: 'help', rel: 'noopener noreferrer' })
    click()
    expect(take()).toEqual([lnk('help', true)])
    const sub = (m: string, attrs = '', trusted = true) => {
      document.body.innerHTML = `<form action="https://example.com/s" target="_blank" method="${m}"><button ${attrs}></button></form>`
      const f = document.body.querySelector('form')!
      const ev = new Event('submit', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'submitter', { value: f.firstElementChild })
      void (trusted && Object.defineProperty(ev, 'isTrusted', { value: true }))
      f.dispatchEvent(ev)
    }
    sub('get', '', false)
    sub('POST')
    sub('dialog')
    sub('get', 'formmethod="POST"')
    sub('get', 'formtarget=""')
    expect(out).toEqual([])
    sub('post', 'formmethod="" formaction=""')
    const frm = { kind: 'form', url: document.URL, target: '_blank', suppressReferrer: false }
    expect(take()).toEqual([frm])
    const f = document.createElement('iframe')
    const sb = async (v: string) => (f.setAttribute('sandbox', v), await Promise.resolve(), take())
    const s = (restricted: boolean, safeOpaque: number) => ({
      kind: 'sandbox',
      restricted,
      safeOpaque
    })
    document.body.appendChild(f)
    expect(await sb('allow-scripts')).toEqual([s(false, 1)])
    expect(await sb('allow-scripts allow-popups')).toEqual([s(true, 0)])
    expect(await sb('allow-scripts')).toEqual([])
  })
})
