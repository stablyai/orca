import { describe, expect, it } from 'vitest'
import { splitUnfocusedBrowserAddress } from './browser-address-display'

describe('splitUnfocusedBrowserAddress', () => {
  it('keeps the scheme for non-loopback http pages, other schemes, credentialed URLs, and raw drafts', () => {
    expect(splitUnfocusedBrowserAddress('http://bank.example.com/login')).toBeNull()
    expect(splitUnfocusedBrowserAddress('http://localhost.example.com/login')).toBeNull()
    expect(splitUnfocusedBrowserAddress('http://0.0.0.0:5173/panes')).toBeNull()
    expect(splitUnfocusedBrowserAddress('file:///Users/dev/index.html')).toBeNull()
    expect(splitUnfocusedBrowserAddress('data:text/html,<h1>Hello</h1>')).toBeNull()
    expect(splitUnfocusedBrowserAddress('about:blank')).toBeNull()
    expect(splitUnfocusedBrowserAddress('chrome://settings')).toBeNull()
    expect(splitUnfocusedBrowserAddress('https://user:secret@example.com/admin')).toBeNull()
    expect(splitUnfocusedBrowserAddress('')).toBeNull()
    expect(splitUnfocusedBrowserAddress('localhost:5173/panes')).toBeNull()
    expect(splitUnfocusedBrowserAddress(' http://localhost:5173/panes')).toBeNull()
  })
})
