import { describe, expect, it } from 'vitest'
import { splitUnfocusedBrowserAddress } from './browser-address-display'

describe('splitUnfocusedBrowserAddress', () => {
  it('strips http and https schemes and splits host from path, query, and hash', () => {
    expect(splitUnfocusedBrowserAddress('http://localhost:5173/panes')).toEqual({
      host: 'localhost:5173',
      rest: '/panes'
    })
    expect(splitUnfocusedBrowserAddress('https://github.com/stablyai/orca?tab=prs#top')).toEqual({
      host: 'github.com',
      rest: '/stablyai/orca?tab=prs#top'
    })
    expect(splitUnfocusedBrowserAddress('http://localhost:5173/')).toEqual({
      host: 'localhost:5173',
      rest: ''
    })
    expect(splitUnfocusedBrowserAddress('http://[::1]:5173/panes')).toEqual({
      host: '[::1]:5173',
      rest: '/panes'
    })
  })

  it('keeps non-http schemes, credentialed URLs, and raw drafts intact', () => {
    expect(splitUnfocusedBrowserAddress('')).toBeNull()
    expect(splitUnfocusedBrowserAddress('localhost:5173/panes')).toBeNull()
    expect(splitUnfocusedBrowserAddress('file:///Users/dev/index.html')).toBeNull()
    expect(splitUnfocusedBrowserAddress('chrome://settings')).toBeNull()
    expect(splitUnfocusedBrowserAddress('https://user:secret@example.com/admin')).toBeNull()
    expect(splitUnfocusedBrowserAddress(' http://localhost:5173/panes')).toBeNull()
  })
})
