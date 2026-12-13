// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserSignInImportOffer } from '../../../../../../shared/browser/cookies/browser-sign-in-import-offer'
import {
  BrowserSignInImportBanner,
  shortBrowserLabel,
  summarizeFailureReason
} from './BrowserSignInImportBanner'

const OFFER: BrowserSignInImportOffer = {
  offerId: 'offer-1',
  site: 'github.com',
  source: {
    browserFamily: 'chrome',
    browserLabel: 'Google Chrome',
    profileDirectory: 'Profile 1',
    profileName: 'Work'
  }
}

afterEach(() => {
  cleanup()
})

describe('shortBrowserLabel', () => {
  it('shortens vendor-prefixed Chrome and Edge while keeping other names as-is', () => {
    expect(shortBrowserLabel('Google Chrome')).toBe('Chrome')
    expect(shortBrowserLabel('Microsoft Edge')).toBe('Edge')
    expect(shortBrowserLabel('Brave')).toBe('Brave')
    expect(shortBrowserLabel('Arc')).toBe('Arc')
    expect(shortBrowserLabel('Safari')).toBe('Safari')
    expect(shortBrowserLabel('Firefox')).toBe('Firefox')
    expect(shortBrowserLabel('Vivaldi')).toBe('Vivaldi')
    expect(shortBrowserLabel('Chromium')).toBe('Chromium')
  })
})

describe('summarizeFailureReason', () => {
  it('keeps concise user-facing errors inline without a details toggle', () => {
    const reason = 'Could not read cookies from Chrome. Make sure Chrome is fully closed.'
    expect(summarizeFailureReason(reason, 'Could not import login from Chrome.')).toEqual({
      summary: reason,
      details: null
    })
  })

  it('splits path-heavy and error-code failures into a concise summary and raw details', () => {
    const withPrefix =
      'Could not read the browser profile: ENOENT: no such file or directory, open /home/alex/.config/google-chrome/Default/Cookies'
    expect(summarizeFailureReason(withPrefix, 'Could not import login from Chrome.')).toEqual({
      summary: 'Could not read the browser profile.',
      details: withPrefix
    })

    const rawCode =
      'EACCES: Keychain prompt cancelled while reading ~/Library/Application Support/Google/Chrome/Profile 2/Cookies'
    expect(summarizeFailureReason(rawCode, 'Could not import login from Chrome.')).toEqual({
      summary: 'Could not import login from Chrome.',
      details: rawCode
    })
  })
})

describe('BrowserSignInImportBanner', () => {
  it('renders single-line offer with shortened browser name, tooltip, a11y roles, and callbacks', () => {
    const onImport = vi.fn()
    const onNever = vi.fn()
    const onDismiss = vi.fn()

    render(
      <BrowserSignInImportBanner
        offer={OFFER}
        phase={{ kind: 'offer' }}
        onImport={onImport}
        onNever={onNever}
        onDismiss={onDismiss}
      />
    )

    const region = screen.getByRole('region', { name: 'Browser login import' })
    expect(region.getAttribute('data-browser-sign-in-import-banner')).toBe('true')

    const title = screen.getByText('Import github.com login from Chrome?')
    expect(title.getAttribute('title')).toBe(
      'Import github.com login from Chrome? (Google Chrome · Work)'
    )
    expect(screen.queryByText(/Other sites stay as they are/i)).toBeNull()

    const neverButton = screen.getByRole('button', { name: 'Don’t ask for this site' })
    expect(neverButton.textContent).toBe('Don’t ask')
    fireEvent.click(neverButton)
    expect(onNever).toHaveBeenCalledTimes(1)

    const importButton = screen.getByRole('button', { name: 'Import' })
    fireEvent.click(importButton)
    expect(onImport).toHaveBeenCalledTimes(1)

    const dismissButton = screen.getByRole('button', { name: 'Not now' })
    fireEvent.click(dismissButton)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('disables actions while importing and exposes status text only when spinner is shown', () => {
    const { rerender } = render(
      <BrowserSignInImportBanner
        offer={OFFER}
        phase={{ kind: 'importing', showSpinner: false }}
        onImport={vi.fn()}
        onNever={vi.fn()}
        onDismiss={vi.fn()}
      />
    )

    expect(screen.queryByRole('status')).toBeNull()
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(
      true
    )
    expect(
      (screen.getByRole('button', { name: 'Don’t ask for this site' }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    expect((screen.getByRole('button', { name: 'Not now' }) as HTMLButtonElement).disabled).toBe(
      true
    )

    rerender(
      <BrowserSignInImportBanner
        offer={OFFER}
        phase={{ kind: 'importing', showSpinner: true }}
        onImport={vi.fn()}
        onNever={vi.fn()}
        onDismiss={vi.fn()}
      />
    )

    expect(screen.getByRole('status').textContent).toBe('Importing…')
  })

  it('shows alert, Retry action, and expandable details toggle for technical failures', () => {
    const onImport = vi.fn()
    const rawReason =
      'Could not read the browser profile: ENOENT: no such file or directory, open /home/alex/.config/google-chrome/Default/Cookies'

    render(
      <BrowserSignInImportBanner
        offer={OFFER}
        phase={{ kind: 'failed', reason: rawReason }}
        onImport={onImport}
        onNever={vi.fn()}
        onDismiss={vi.fn()}
      />
    )

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Could not read the browser profile.')
    expect(alert.textContent).not.toContain('ENOENT')

    const toggle = screen.getByRole('button', { name: 'Show details' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const controlsId = toggle.getAttribute('aria-controls')
    expect(controlsId).toBeTruthy()
    expect(document.getElementById(controlsId!)).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe('Hide details')
    expect(document.getElementById(controlsId!)?.textContent).toBe(rawReason)

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById(controlsId!)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onImport).toHaveBeenCalledTimes(1)
  })
})
