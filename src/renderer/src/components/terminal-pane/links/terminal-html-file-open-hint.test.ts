import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildHttpLinkActions,
  httpLinkActionDestinationsFor,
  httpLinkDirectClickDestination
} from '@/lib/browser/navigation/http-link-destinations'
import { getTerminalHtmlFileOpenHint } from './terminal-link-open-hints'

afterEach(() => {
  vi.unstubAllGlobals()
})

// Each case: the hover hint, the chooser's Shift badge and the Shift+Cmd/Ctrl destination of a local HTML file.
const CASES = [
  {
    preferred: 'system',
    switchOn: false,
    shiftOpens: 'system',
    mac: 'Click for actions, ⌘+click to open, or ⇧⌘+click for system browser',
    other: 'Click for actions, Ctrl+click to open, or Shift+Ctrl+click for system browser',
    alternateBadge: false
  },
  {
    preferred: 'system',
    switchOn: true,
    shiftOpens: 'orca',
    mac: 'Click for actions, ⌘+click to open, or ⇧⌘+click to open in Orca',
    other: 'Click for actions, Ctrl+click to open, or Shift+Ctrl+click to open in Orca',
    alternateBadge: true
  },
  {
    preferred: 'orca',
    switchOn: false,
    shiftOpens: 'system',
    mac: 'Click for actions, ⌘+click to open, or ⇧⌘+click for system browser',
    other: 'Click for actions, Ctrl+click to open, or Shift+Ctrl+click for system browser',
    alternateBadge: true
  },
  {
    preferred: 'orca',
    switchOn: true,
    shiftOpens: 'system',
    mac: 'Click for actions, ⌘+click to open, or ⇧⌘+click for system browser',
    other: 'Click for actions, Ctrl+click to open, or Shift+Ctrl+click for system browser',
    alternateBadge: true
  }
] as const

describe('a local HTML file hint names what Shift+Cmd/Ctrl opens (C16 F4)', () => {
  it.each(CASES)(
    'preferred $preferred, Shift switch on: $switchOn',
    ({ preferred, switchOn, shiftOpens, mac, other, alternateBadge }) => {
      // The same builder localHtmlFileDestinations() uses for a local file.
      const destinations = httpLinkActionDestinationsFor(
        { openLinksInApp: preferred === 'orca', openLinksInAppModifierInverts: switchOn },
        { kind: 'local' },
        false
      )
      expect(httpLinkDirectClickDestination(destinations, true)).toBe(shiftOpens)
      expect(httpLinkDirectClickDestination(destinations, false)).toBe(preferred)
      const alternate = buildHttpLinkActions(destinations, () => {}).alternate
      expect(alternate?.noShiftShortcut !== true).toBe(alternateBadge)

      vi.stubGlobal('navigator', { userAgent: 'Macintosh; Intel Mac OS X' })
      expect(getTerminalHtmlFileOpenHint(destinations)).toBe(mac)
      vi.stubGlobal('navigator', { userAgent: 'X11; Linux x86_64' })
      expect(getTerminalHtmlFileOpenHint(destinations)).toBe(other)
    }
  )
})
