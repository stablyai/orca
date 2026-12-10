import { describe, expect, it } from 'vitest'
import { splitUnfocusedBrowserAddress } from './browser-address-display'

describe('splitUnfocusedBrowserAddress', () => {
  it('strips https always and splits host from path, query, and hash', () => {
    expect(splitUnfocusedBrowserAddress('https://github.com/stablyai/orca?tab=prs#top')).toEqual({
      host: 'github.com',
      rest: '/stablyai/orca?tab=prs#top'
    })
    expect(splitUnfocusedBrowserAddress('https://bank.example.com/login')).toEqual({
      host: 'bank.example.com',
      rest: '/login'
    })
    expect(splitUnfocusedBrowserAddress('https://example.com/')).toEqual({
      host: 'example.com',
      rest: ''
    })
  })

  it('strips http only for loopback hosts (localhost, 127.0.0.0/8, ::1)', () => {
    expect(splitUnfocusedBrowserAddress('http://localhost:5173/panes')).toEqual({
      host: 'localhost:5173',
      rest: '/panes'
    })
    expect(splitUnfocusedBrowserAddress('http://localhost:5173/')).toEqual({
      host: 'localhost:5173',
      rest: ''
    })
    expect(splitUnfocusedBrowserAddress('http://127.0.0.1:3000/api')).toEqual({
      host: '127.0.0.1:3000',
      rest: '/api'
    })
    expect(splitUnfocusedBrowserAddress('http://127.0.0.2/status')).toEqual({
      host: '127.0.0.2',
      rest: '/status'
    })
    expect(splitUnfocusedBrowserAddress('http://[::1]:5173/panes')).toEqual({
      host: '[::1]:5173',
      rest: '/panes'
    })
  })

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
