// @vitest-environment happy-dom
import type { Window as HappyDOMWindow } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { BrowserGuestNoOpenerNavigation } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import { installBrowserGuestNoOpenerNavigationReport } from './browser-guest-noopener-navigation-report'

describe('installBrowserGuestNoOpenerNavigationReport', () => {
  it('skips post/dialog forms, reports target, and respects late-registered window bubble preventDefault', async () => {
    const { happyDOM }: Window & { happyDOM?: HappyDOMWindow['happyDOM'] } = window
    if (happyDOM) {
      happyDOM.settings.navigation.disableChildPageNavigation = true
      happyDOM.settings.navigation.disableFallbackToSetURL = true
    }
    const reports: (BrowserGuestNoOpenerNavigation | null)[] = []
    installBrowserGuestNoOpenerNavigationReport((report) => reports.push(report))

    const link = document.createElement('a')
    link.href = 'https://auth.example.com/login'
    link.target = '_blank'
    document.body.appendChild(link)
    const prevent = (e: MouseEvent): void => e.preventDefault()
    const click = (): void =>
      void link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const addLateWin = (): void => window.addEventListener('click', prevent, { once: true })
    const addDocWin = (): void => document.addEventListener('click', addLateWin, { once: true })
    link.addEventListener('click', addLateWin, { once: true })
    click()
    link.addEventListener('click', addDocWin, { once: true })
    click()
    expect(reports).toEqual([])
    link.addEventListener(
      'click',
      () => document.documentElement.addEventListener('click', addDocWin, { once: true }),
      { once: true }
    )
    click()
    await Promise.resolve()
    expect(reports.at(-1)).toBeNull()
    reports.length = 0

    link.target = 'help'
    link.rel = 'noopener noreferrer'
    click()
    expect(reports.splice(0)).toEqual([
      { kind: 'link', url: link.href, target: 'help', suppressReferrer: true }
    ])

    const submit = (method: string, fm?: string): void => {
      document.body.innerHTML = `<form action="https://example.com/s" target="_blank" method="${method}"><button${fm ? ` formmethod="${fm}"` : ''}></button></form>`
      const form = document.body.querySelector('form')!
      const ev = new Event('submit', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'submitter', { value: form.firstElementChild })
      form.dispatchEvent(ev)
    }
    for (const [m, fm] of [['POST'], ['dialog'], ['get', 'POST'], ['get', 'dialog']]) {
      submit(m, fm)
    }
    expect(reports).toEqual([])
    submit('post', 'GET')
    expect(reports).toEqual([
      { kind: 'form', url: 'https://example.com/s', target: '_blank', suppressReferrer: false }
    ])
  })
})
