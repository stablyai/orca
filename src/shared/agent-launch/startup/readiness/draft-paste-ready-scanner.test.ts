import { describe, expect, it } from 'vitest'
import { createDraftPasteReadyScanner } from './draft-paste-ready-scanner'
import { createDraftPasteReadyScannerGroup } from './draft-paste-ready-scanner-group'
import type { DraftPasteMarkerSignal } from '../../catalog/tui-agent-config-types'

function chunkBy(stream: string, size: number): string[] {
  const out: string[] = []
  for (let i = 0; i < stream.length; i += size) {
    out.push(stream.slice(i, i + size))
  }
  return out
}

describe('DraftPasteReadyScanner byte-split equivalence', () => {
  const cases: {
    name: string
    signal: DraftPasteMarkerSignal
    stream: string
    expectedArmQuiet: boolean
  }[] = [
    {
      name: 'bracketed paste + show cursor (render-cursor-after-bracketed-paste)',
      signal: 'render-cursor-after-bracketed-paste',
      stream: 'plain\x1b[32mlog\x1b[0m\x1b[?2004hbooting...\x1b[?25h',
      expectedArmQuiet: false
    },
    {
      name: 'alt screen + prompt (grok-composer-prompt)',
      signal: 'grok-composer-prompt',
      stream: '❯ ignored-in-shell\x1b[?2004h\x1b[?1049hloading\x1b[31m...\x1b[0m❯',
      expectedArmQuiet: true
    },
    {
      name: 'color palette mode + NBSP prompt with exit and re-entry (claude-composer-prompt)',
      signal: 'claude-composer-prompt',
      stream: 'log\x1b[?2031h\x1b[?2031l❯\u00a0ignored\x1b[?2004h\x1b[?2031hready ❯\u00a0',
      expectedArmQuiet: true
    },
    {
      name: 'inline synchronized frame wipe + box corner (zcode-composer-prompt)',
      signal: 'zcode-composer-prompt',
      stream: '╭ ignored\x1b[?2026h\x1b[2Jheader ╭',
      expectedArmQuiet: false
    },
    {
      name: 'alt screen exit revokes then inline sync frame arms (zcode-composer-prompt)',
      signal: 'zcode-composer-prompt',
      stream: '\x1b[?1049h\x1b[?1049l╭ revoked\x1b[?2026h\x1b[2J╭ live',
      expectedArmQuiet: false
    }
  ]

  for (const tc of cases) {
    it(`fires identically across 1, 2, 3, 5, and full-chunk splits: ${tc.name}`, () => {
      for (const chunkSize of [1, 2, 3, 5, tc.stream.length]) {
        const scanner = createDraftPasteReadyScanner(tc.signal)
        let fired = false
        let everArmedQuiet = false
        for (const chunk of chunkBy(tc.stream, chunkSize)) {
          const result = scanner.observe(chunk)
          if (result.ready) {
            fired = true
          }
          if (result.armQuietTimer) {
            everArmedQuiet = true
          }
        }
        expect(fired).toBe(true)
        if (chunkSize === 1) {
          expect(everArmedQuiet).toBe(tc.expectedArmQuiet)
        }
      }
    })
  }

  it('rejoins a split ESC[? anchor across non-matching chunks and rejects revoked markers', () => {
    const scanner = createDraftPasteReadyScanner('claude-composer-prompt')
    expect(scanner.observe('plain log\x1b').ready).toBe(false)
    expect(scanner.observe('[').ready).toBe(false)
    expect(scanner.observe('?').ready).toBe(false)
    expect(scanner.observe('2031').ready).toBe(false)
    expect(scanner.observe('h').ready).toBe(false)
    expect(scanner.observe('❯\u00a0').ready).toBe(true)

    const revoked = createDraftPasteReadyScanner('zcode-composer-prompt')
    for (const ch of chunkBy('\x1b[?2026h\x1b[2J\x1b[?2026l╭', 1)) {
      expect(revoked.observe(ch).ready).toBe(false)
    }
  })

  it('group prefilter matches individual scanners across 1-byte and multi-byte splits', () => {
    const signals: DraftPasteMarkerSignal[] = [
      'claude-composer-prompt',
      'grok-composer-prompt',
      'zcode-composer-prompt',
      'render-cursor-after-bracketed-paste'
    ]
    const stream =
      '\x1b[32mINFO\x1b[0m plain output\x1b[?2031h❯\u00a0\x1b[?2031l' +
      'more logs\x1b[?2026h\x1b[2J╭\x1b[?2026l'

    for (const chunkSize of [1, 2, 3, 7, stream.length]) {
      const group = createDraftPasteReadyScannerGroup(signals)
      for (const chunk of chunkBy(stream, chunkSize)) {
        group.observe(chunk)
      }
      expect(group.hasSeen('claude-composer-prompt')).toBe(true)
      expect(group.hasSeen('zcode-composer-prompt')).toBe(true)
      expect(group.hasSeen('grok-composer-prompt')).toBe(false)
      expect(group.hasSeen('render-cursor-after-bracketed-paste')).toBe(false)
    }
  })
})
