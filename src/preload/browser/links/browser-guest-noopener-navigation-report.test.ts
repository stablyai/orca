// @vitest-environment happy-dom
import type { Window as HappyDOMWindow } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { BrowserGuestNoOpenerNavigation } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import { installBrowserGuestNoOpenerNavigationReport } from './browser-guest-noopener-navigation-report'

describe('installBrowserGuestNoOpenerNavigationReport', () => {
  it('skips post/dialog forms, reports target, and respects later window bubble preventDefault', () => {
    const { happyDOM }: Window & { happyDOM?: HappyDOMWindow['happyDOM'] } = window
    if (happyDOM) {
      happyDOM.settings.navigation.disableChildPageNavigation = true
      happyDOM.settings.navigation.disableFallbackToSetURL = true
    }
    const reports: BrowserGuestNoOpenerNavigation[] = []
    installBrowserGuestNoOpenerNavigationReport((report) => reports.push(report))

    const link = document.createElement('a')
    link.href = 'https://auth.example.com/login'
    link.target = '_blank'
    document.body.appendChild(link)
    const prevent = (e: MouseEvent): void => e.preventDefault()
    window.addEventListener('click', prevent, false)
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    window.removeEventListener('click', prevent, false)
    expect(reports).toEqual([])

    link.target = 'help'
    link.rel = 'noopener noreferrer'
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(reports.splice(0)).toEqual([
      {
        kind: 'link',
        url: 'https://auth.example.com/login',
        target: 'help',
        suppressReferrer: true
      }
    ])

    const submit = (method: string, formmethod?: string): void => {
      document.body.innerHTML = `<form action="https://example.com/s" target="_blank" method="${method}"><button${formmethod ? ` formmethod="${formmethod}"` : ''}></button></form>`
      const form = document.body.querySelector('form')!
      const ev = new Event('submit', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'submitter', { value: form.firstElementChild })
      form.dispatchEvent(ev)
    }
    submit('POST')
    submit('dialog')
    submit('get', 'POST')
    submit('get', 'dialog')
    expect(reports).toEqual([])
    submit('post', 'GET')
    expect(reports).toEqual([
      { kind: 'form', url: 'https://example.com/s', target: '_blank', suppressReferrer: false }
    ])
  })
})
